/**
 * 守卫：订阅中心「候选」懒加载契约（2026-09-30）
 * ─────────────────────────────────────────────────────────────
 * 背景：一条 media/search 在云端是**一页多源拼接**（图片 = 360 + Bing；视频 = B站 20/页 + Bing），
 * 一页可达几十行。旧实现把整页一次性塞进 setData 并全部渲染 ⇒ 首屏重、列表长、挑一条要滑半天
 * （用户反馈的「选择设置时操作繁琐」）。
 *
 * 现状改成「本地窗口 + 按需分批」：
 *   ① 前端只渲染 CANDS_BATCH 行；`pushCands` **只是 `this._candsBuf` 的可见窗口**
 *      ⇒ 任何绕过窗口、直接整份写 `pushCands` 的改动都会让懒加载静默失效（列表又变长）。
 *   ② 翻批顺序必须「先吃本地缓冲、再联网」：本地还有没显示的行却去发网络请求 ⇒ 白等 12 秒。
 *   ③ 跨页必须按 key 去重：上游分页边界天然重叠（Bing 的 first 步长 ≠ 它一次给的条数），
 *      不去重「加载更多」就会把同一行再摆一遍。
 *   ④ 云端 pageSize 只能作用于**图片 / 音频**：视频的 B站源页大小由平台固定 20/页，
 *      改小会与上一页错位（漏结果 / 重结果）。
 *   ⑤ 缩略图报错要同时清缓冲池，否则下次重绘又露出裂图。
 *
 * 运行：node scripts/verify-subscribe-cands-lazy.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const read = (p) => fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''

const subJs = read(P('miniprogram', 'pages', 'subscribe', 'push', 'index.js')) // 2026-10-08：候选懒加载已随「定时内容推送」抽离到 push 子页
const subWxml = read(P('miniprogram', 'pages', 'subscribe', 'push', 'index.wxml'))
const subWxss = read(P('miniprogram', 'pages', 'subscribe', 'push', 'index.wxss'))
const apiJs = read(P('cloudfunctions', 'qq-bot-api', 'index.js'))

const checks = []
const check = (name, cond, detail) => checks.push({ name, ok: !!cond, detail: detail || '' })

/* ── 源码提取 ──
 * 🚨 提取不到必须判失败，而不是让后面的正则「在空串上静默通过」——
 *    守卫假绿最常见的来源就是「函数被改名/搬家后，断言仍对着空串为真」。 */
function methodBody(src, name) {
  const m = src.match(new RegExp('\\n  (?:async )?' + name + '\\s*\\([\\s\\S]*?\\n  \\},'))
  return m ? m[0] : ''
}
function fnBody(src, name) {
  const m = src.match(new RegExp('\\nasync function ' + name + '\\s*\\([\\s\\S]*?\\n\\}'))
  return m ? m[0] : ''
}

const paint = methodBody(subJs, '_candsPaint')
const reveal = methodBody(subJs, '_candsReveal')
const nextBatch = methodBody(subJs, '_candsNextBatch')
const fetchCands = methodBody(subJs, 'fetchPushCands')
const fetchPage = methodBody(subJs, '_fetchCandsPage')
const reachBottom = methodBody(subJs, 'onReachBottom')
const thumbErr = methodBody(subJs, 'onCandThumbErr')
const imgSearch = fnBody(apiJs, '_searchImageMedia')
const audioSearch = fnBody(apiJs, '_searchAudioMedia')
const mediaSearch = fnBody(apiJs, 'handleMediaSearch')

const extracted = { paint, reveal, nextBatch, fetchCands, fetchPage, reachBottom, thumbErr, imgSearch, audioSearch, mediaSearch }
const missed = Object.keys(extracted).filter(k => !extracted[k])
check(
  '十个关键函数体全部提取成功（提取数 > 0）',
  missed.length === 0,
  '未提取到：' + (missed.join(', ') || '无') + ' —— 函数被改名/搬家后守卫会假绿，必须先修提取'
)

/* ① 前端：窗口化 —— pushCands 只能由 _candsPaint 从缓冲池切片写入 */
check(
  'pushCands 只从缓冲池切片写入（buf.slice(0, n)）',
  /buf\.slice\(0,\s*n\)/.test(paint),
  '_candsPaint 必须写 pushCands: this._syncCandPicked(buf.slice(0, n), picks)'
)
const pushCandsAssigns = (subJs.match(/^\s+pushCands:\s/gm) || []).length
check(
  '整份 pushCands 赋值点恰好 3 处（data 初值 / _candReset / _candsPaint）',
  pushCandsAssigns === 3,
  '实测 ' + pushCandsAssigns + ' 处 —— 多出来的一处很可能是「整份写 pushCands」，会把懒加载打回原形'
)
check(
  'pick 处理器不再整份重绘候选列表',
  !/_syncCandPicked\(\s*this\.data\.pushCands/.test(subJs),
  '旧写法 _syncCandPicked(this.data.pushCands, picks) 会整份重算，应一律改为 _candsPaint(...)'
)
const paintCalls = (subJs.match(/_candsPaint\(this\.data\.pushCandsShown/g) || []).length
check(
  '选中 / 清空 / 逐条移除 三处都走窗口重绘',
  paintCalls >= 3,
  '实测 _candsPaint(this.data.pushCandsShown, ...) 调用 ' + paintCalls + ' 处（应 ≥3）'
)

/* ② 前端：翻批顺序 —— 先吃本地缓冲，见底才联网 */
check(
  '翻批先展开本地缓冲，再联网翻页',
  /_candsReveal\(CANDS_BATCH\)/.test(nextBatch) &&
    nextBatch.indexOf('_candsReveal(CANDS_BATCH)') < nextBatch.indexOf('_fetchCandsPage('),
  '_candsNextBatch 必须「本地还有 ⇒ _candsReveal；见底 ⇒ _fetchCandsPage」，顺序不能反'
)
check(
  '仍有「没有更多了」的兜底提示（本地空 + 云端无下一页）',
  /没有更多了/.test(nextBatch) && /_candsCloudMore/.test(nextBatch),
  '_candsNextBatch 末段必须对「本地见底且云端无更多」给出提示，而不是静默'
)
check(
  '首次渲染只露 CANDS_BATCH 行（不是整页）',
  /Math\.min\(buf\.length,\s*CANDS_BATCH\)/.test(fetchPage),
  '_fetchCandsPage 从头拉时 nextShown 必须是 min(buf.length, CANDS_BATCH)'
)
check(
  '向云端请求带上 pageSize（要更小的批次）',
  /pageSize:\s*CANDS_PAGE_SIZE/.test(fetchPage) && /const CANDS_PAGE_SIZE\s*=\s*\d+/.test(subJs),
  'API.media.search 必须带 pageSize，且 CANDS_PAGE_SIZE 已定义'
)

/* ③ 前端：跨页去重 */
check(
  '跨页按 key 去重（上游分页边界天然重叠）',
  /seen\[row\.key\]/.test(fetchPage) && /for \(const r of buf\) seen\[r\.key\] = 1/.test(fetchPage),
  '_fetchCandsPage 追加前必须用已在本地的 key 建 seen 表，跳过重复行'
)

/* ④ 前端：滚动懒加载入口 + 提示 */
check(
  'onReachBottom 接上懒加载（且只在候选区展开 / 还有更多时动作）',
  /onReachBottom\(\)/.test(reachBottom) &&
    /pushCandsOpen/.test(reachBottom) && /pushCandsMore/.test(reachBottom) &&
    /_candsNextBatch\(\)/.test(reachBottom),
  'onReachBottom 必须以 pushCandsOpen + pushCandsMore 作闸门，再调 _candsNextBatch'
)
check(
  '缩略图报错同步清掉缓冲池里的地址',
  /buf\[idx\]\.thumb\s*=\s*''/.test(thumbErr),
  '只改渲染层的话，下次 _candsPaint 重绘会又把裂图地址摆回来'
)
check(
  '缩略图看大图用整份缓冲池（不只渲染窗口）',
  /this\._candsBuf/.test(methodBody(subJs, 'onCandThumb')),
  'onCandThumb 的 urls 应取 _candsBuf，否则看图器里只能滑到已渲染的几张'
)

/* ⑤ 前端：状态字段齐备 */
for (const f of ['pushCandsShown', 'pushCandsBufLen', 'pushCandsLoadingMore', 'pushCandsMoreLabel', 'pushCandsCountTip']) {
  check('data 字段 ' + f + ' 已声明', new RegExp('\\n\\s+' + f + ':').test(subJs), '缺该字段会让 wxml 绑定恒空 / 重绘丢状态')
}

/* ⑥ WXML：计数提示 + 两处加载入口（顶部 ops + 列表末尾） */
check(
  'wxml 渲染计数提示 pushCandsCountTip',
  /pushCandsCountTip/.test(subWxml),
  '「已显示 8/46 条」这类计数提示必须渲染，否则用户不知道还有多少'
)
const moreEntries = (subWxml.match(/data-more="1"/g) || []).length
check(
  'wxml 有 2 个加载入口（顶部 ops + 列表末尾），都指向同一个方法',
  moreEntries >= 2 && /pushCandsMoreLabel/.test(subWxml),
  '实测 data-more="1" 有 ' + moreEntries + ' 处（应 ≥2），且文案走 pushCandsMoreLabel'
)

/* ⑦ WXSS：新增类必须真的定义（否则点了没样式的空白块） */
check('wxss 定义了 .cd-more', /\.cd-more\s*\{/.test(subWxss), '列表末尾的「继续加载」需要 .cd-more 样式')
check('wxss 定义了 .cd-more.is-busy', /\.cd-more\.is-busy\s*\{/.test(subWxss), '加载中的置灰态')

/* ⑧ 云端：pageSize 只作用于图片 / 音频，视频忽略 */
check(
  'handleMediaSearch 读 pageSize 并夹到 6..30（不传 ⇒ 各源原默认）',
  /event\.pageSize/.test(mediaSearch) && /Math\.max\(6,\s*Math\.min\(30,\s*reqSize\)\)/.test(mediaSearch),
  'pageSize 必须夹范围，且 reqSize 为 0 时回落各源默认（老调用方行为不变）'
)
check(
  '视频源不消费 pageSize（B站固定 20/页，改小会错位）',
  /_searchVideoMedia\(keyword,\s*page\)/.test(mediaSearch),
  'video 分支必须调 _searchVideoMedia(keyword, page)，不得传 pageSize'
)
check(
  '图片源按 per 走步长（360 的 sn/pn 与 Bing 的 first/count 同一值）',
  /Math\.max\(6,\s*Math\.min\(30,\s*Number\(size\) \|\| 30\)\)/.test(imgSearch) &&
    /'&sn=' \+ pn \+ '&pn=' \+ per/.test(imgSearch) &&
    /'&first=' \+ pn \+ '&count=' \+ per/.test(imgSearch),
  '步长必须与单页条数一致，否则翻页错位漏结果'
)
check(
  '视频 Bing 取条数与步长对齐（30，而非 60）',
  /_mediaPickBingBlocks\(html,\s*30\)/.test(apiJs) && !/_mediaPickBingBlocks\(html,\s*60\)/.test(apiJs),
  'Bing 视频 first 步长是 30，取 60 会让跨页出现重复行（前端跨页去重也救不回同一批里的重复）'
)
check(
  '音频源按 page/pageSize 切片并回真实 hasMore',
  /_searchAudioMedia\(keyword,\s*page,\s*size\)/.test(audioSearch) &&
    /hasMore:\s*\(start \+ per\) < pool\.length/.test(audioSearch),
  '音频原先「一次给全（不分页）」，必须改成切片 + 真实 hasMore'
)
check(
  '音频池子有短 TTL 缓存（否则每次「加载更多」都重打 3 个音源）',
  /_audioPool/.test(audioSearch) && /Date\.now\(\) - _audioPool\.ts\) < \d+/.test(audioSearch),
  '_audioPool 必须带 TTL 复用；冷实例重搜是可接受降级'
)
check(
  'media/search 仍回 hasMore（富媒体页依赖它）',
  /hasMore:\s*hasMore/.test(mediaSearch),
  '富媒体页 searchHasMore 取自该字段，不能丢'
)

/* ── 输出 ── */
let failed = 0
console.log('══════════ 守卫：订阅中心「候选」懒加载契约 ══════════')
for (const c of checks) {
  console.log('  ' + (c.ok ? '✅' : '❌') + ' ' + c.name + (c.ok ? '' : '\n       ↳ ' + c.detail))
  if (!c.ok) failed++
}
console.log('')
if (failed) {
  console.log('❌ ' + failed + ' 项未通过（懒加载会静默退化：列表又变长 / 重复行 / 白等 12 秒）')
  process.exit(1)
}
console.log('✅ 全部 ' + checks.length + ' 项通过')
process.exit(0)
