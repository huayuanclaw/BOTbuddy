'use strict'
/**
 * 守卫：早餐音乐「能正常发送」（2026-11-07）
 * ─────────────────────────────────────────────────────────────
 * 故障：用户截图「注意：早餐音乐：按「猫和老鼠」没取到真实音源…已拒绝把演示数据当真歌发送」。
 * 根因：web-music-api 的 search 只给 name/artist/songId/cover/duration，**不给播放直链**；
 *   旧版 tasks.js 把「one.url 非空」当成功判据 ⇒ 只要选早餐音乐就 100% 构建失败，
 *   executeTask 在 built.ok=false 时直接 return，手动 / 定时都一条也发不出去。
 * 修法：对齐小程序云端 2026-10-21 定稿 —— 不发音频文件（语音条 / 下载卡片），
 *   发「封面卡片 + ▶ 播放按钮 → QQ音乐 songDetail 播放页」；
 *   拿不到 songmid 出无按钮卡并如实说明；音源全挂按关键词发纯文本卡，绝不整体失败。
 *
 * 本守卫全部 vm / Module._compile 真跑（不是正则猜）：
 *   A 源码契约（含状态机剔注释的否定断言 + 自证保留率）
 *   B task/build 四态 + 边界
 *   C executeTask 用假 QQ 真发（不发任何真实消息）
 *   D media.js resolveQQMusicUrl 真跑（假 fetch）
 *   E 变异测试：恢复旧判据 / 采用演示数据 / 搜索页死链 / 音源挂就失败 / 正文裸链 / 媒体类型回退
 *
 * 运行：node scripts/verify-breakfast-song.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const Module = require('module')

const ROOT = path.resolve(__dirname, '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const tasksRaw = R('server/src/actions/tasks.js')
const mediaRaw = R('server/src/actions/media.js')
const pageRaw = R('desktop/src/pages/subscribe/SubscribePush.page.tsx')
const P = {
  qq: path.join(ROOT, 'server', 'src', 'qqClient.js'),
  daily: path.join(ROOT, 'server', 'src', 'daily.js'),
  feeds: path.join(ROOT, 'server', 'src', 'feeds.js'),
  media: path.join(ROOT, 'server', 'src', 'actions', 'media.js'),
  tasks: path.join(ROOT, 'server', 'src', 'actions', 'tasks.js'),
  botCred: path.join(ROOT, 'server', 'src', 'botCredential.js'),
}

let pass = 0, fail = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 260))) }
}

// 状态机剔注释：否定断言不能拿注释里的「反例说明」自命中（守卫自身最会骗人）
function stripJsComments(src) {
  // ⚠️ 必须跳过字符串字面量：'https://y.qq.com/...' 里的 // 不是注释，
  //    漏掉这层会把 return mid ? (...) 整行吃掉 ⇒ 否定断言「假绿」。
  let out = '', i = 0, state = 'code', quote = ''
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (state === 'code' && (c === "'" || c === '"' || c === '`')) {
      state = 'string'; quote = c; out += c; i++; continue
    }
    if (state === 'string') {
      out += c
      if (c === '\\') { out += (n || ''); i += 2; continue }
      if (c === quote) { state = 'code'; quote = '' }
      i++; continue
    }
    if (state === 'code' && c === '/' && n === '/') { state = 'line'; i += 2; continue }
    if (state === 'code' && c === '/' && n === '*') { state = 'block'; i += 2; continue }
    if (state === 'line' && c === '\n') { state = 'code'; out += '\n'; i++; continue }
    if (state === 'block' && c === '*' && n === '/') { state = 'code'; i += 2; continue }
    if (state === 'code') out += c
    i++
  }
  return out
}
const tasksCode = stripJsComments(tasksRaw)
const mediaCode = stripJsComments(mediaRaw)

// ════════════════════ A. 源码契约 ════════════════════
console.log('\n=== A. 源码契约（先断言提取数 > 0，剔注释自证）===')
ok('A0 三份源码都读到且剔注释后保留率 ≥60%（否定断言有牙齿）',
  tasksRaw.length > 20000 && mediaRaw.length > 8000 && pageRaw.length > 12000 &&
  tasksCode.length / tasksRaw.length >= 0.6 && mediaCode.length / mediaRaw.length >= 0.6,
  { tasks: tasksCode.length / tasksRaw.length, media: mediaCode.length / mediaRaw.length })
ok('A1 song 分支不再以「音源直链非空」当成功判据',
  !/one\.url \|\| ''/.test(tasksCode) && !/if \(!one \|\| !u/.test(tasksCode) &&
  /const hasTrack = /.test(tasksCode))
ok('A2 播放入口走 QQ音乐 songmid，且把 playUrl 交给 media（卡片按钮唯一来源）',
  /resolveQQMusicUrl\(name, singer, 2500\)/.test(tasksCode) &&
  /media: \{ kind: 'music', url: playUrl \}/.test(tasksCode) &&
  /正文刻意不写裸链/.test(tasksRaw))
ok('A3 media.js 只拼 songDetail 播放页，绝不用搜索页凑死链',
  /return mid \? \('https:\/\/y\.qq\.com\/n\/ryqq\/songDetail\/' \+ mid\) : ''/.test(mediaCode) &&
  !/return\s+['"]https:\/\/y\.qq\.com\/n\/ryqq\/search/.test(mediaCode) &&
  !/'https:\/\/y\.qq\.com\/n\/ryqq\/search\?w='/.test(mediaCode))
ok('A4 四态齐备：无按钮卡 / 关键词当歌名 / 演示数据拒绝 / mid 如实失败',
  /绝不给死链/.test(tasksRaw) && /未匹配到曲目/.test(tasksCode) &&
  /已拒绝采用/.test(tasksCode) && /未接通 \/ MOCK 不算成功/.test(tasksCode))
ok('A5 音频检索预算压进 15 秒预览时限（3s/源 + 2.5s songmid）',
  /setTimeout\(rej, 3000\)/.test(mediaCode) && /timeoutMs\) \|\| 2500/.test(mediaCode) &&
  /\.timeout\(15000\)/.test(pageRaw))
ok('A6 前端早餐音乐不再误显示「媒体类型：图片」',
  (() => {
    // 源码写法有两种：`(f.srcKey === 'webSearch') && (` 与 `{f.srcKey === 'webSearch' && (`
    // 正则要同时吃下这两种，否则会「假红」（判据没匹配上 ≠ 源码有问题）
    const line = (pageRaw.match(/f\.srcKey === 'webSearch'[^\n]{0,120}\)? && \(/) || [''])[0]
    return line.length > 0 && line.indexOf("'song'") < 0 && pageRaw.indexOf('音乐推送固定按音频曲目检索') >= 0
  })(), (pageRaw.match(/f\.srcKey === 'webSearch'[^\n]{0,120}\)? && \(/) || [''])[0])
ok('A7 前端说明与示意卡同步新口径（不是语音条 / 下载卡片、无播放入口仍可发）',
  pageRaw.indexOf('没匹配到 QQ音乐版本仍会发无按钮卡片') >= 0 &&
  pageRaw.indexOf('不是语音条 / 下载卡片') >= 0 &&
  pageRaw.indexOf('演示曲目一律不采用') >= 0 &&
  pageRaw.indexOf('本次没有播放入口，不挂按钮') >= 0)

// ════════════════════ 假依赖 / 真跑 ════════════════════
const Q = { sends: [], reset() { this.sends = [] } }
const fakeQQ = {
  currentCred: () => ({ appId: 'APP1', secret: 'SEC1' }),
  getMusicUrl: async () => ({ ok: false, configured: false, data: { url: 'https://example.invalid/mock.mp3' }, note: 'MOCK' }),
  async sendGroupMessage(id, body) { return this._rec('group', id, body) },
  async sendC2cMessage(id, body, msgType) { return this._rec('c2c', id, body, msgType) },
  async sendChannelMessage(id, body) { return this._rec('channel', id, body) },
  _rec(kind, id, body, msgType) {
    Q.sends.push({ kind, id, body, msgType })
    return { ok: true, configured: true, data: { message_id: 'MSG-' + Q.sends.length } }
  },
}
const p2 = n => String(n).padStart(2, '0')
const fakeDaily = {
  bjNow: () => new Date(Date.now() + 8 * 3600 * 1000),
  bjDateStr: d => d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate()),
  lunarStr: () => '十月初一',
  newsOf: async () => ({ ok: true, items: [] }),
  buildDaily: async () => ({ text: '早安正文', modules: [], sections: [] }),
}
const fakeFeeds = { rssFeedItems: async () => ({ items: [], reason: '' }) }

const MEDIA_CALLS = [], QM_CALLS = []
let SONG_MODE = 'real'      // real | mock | empty | throw
let QM_MODE = 'hit'         // hit | miss
const TRACK = {
  title: '花好月圆', artist: '民乐团', songId: '524543708',
  cover: 'http://p1.music.126.net/cover.jpg', duration: 214, source: 'netease', url: ''
}
const QM_URL = 'https://y.qq.com/n/ryqq/songDetail/001fwRAq4SzVo5'
// 2026-12-13：封面可用性预检。COVERS 决定「某个 URL 返回什么」，
// 用来复现真实故障 —— 咪咕封面 Content-Type 是 application/octet-stream（且 URL 无扩展名），
// QQ 手机端按 URL 下载后判不出类型 ⇒ 卡片显示「加载失败」。
//   'image/jpeg'  → 正常图片（可发）
//   'octet'       → 真 JPEG 但 Content-Type 不是 image/*（手机端加载失败，必须剔除）
//   '404'         → 失效图
const COVERS = {
  'http://p1.music.126.net/cover.jpg': 'image/jpeg',
  'https://p1.music.126.net/cover.jpg': 'image/jpeg',
}
function coverKindOf(u) {
  const s = String(u || '')
  if (COVERS[s] !== undefined) return COVERS[s]
  if (s.indexOf('octet') >= 0) return 'octet'
  if (s.indexOf('missing') >= 0) return '404'
  return 'image/jpeg'
}
const fakeMedia = {
  searchExternal: async (type, keyword) => {
    MEDIA_CALLS.push({ type, keyword })
    if (SONG_MODE === 'throw') throw new Error('音源模块崩溃')
    if (SONG_MODE === 'mock') return { mock: true, sources: [], list: [{ title: '演示曲目', artist: '演示歌手', url: 'https://example.invalid/mock.mp3' }] }
    if (SONG_MODE === 'empty') return { mock: false, sources: [], list: [] }
    if (SONG_MODE === 'badcover') {
      // 真实故障形态：封面是 octet-stream（手机端加载失败）
      const t = JSON.parse(JSON.stringify(TRACK))
      t.cover = 'https://d.musicapp.migu.cn/octet-cover'
      return { mock: false, sources: ['migu'], list: [t] }
    }
    return { mock: false, sources: ['netease'], list: [JSON.parse(JSON.stringify(TRACK))] }
  },
  resolveQQMusicUrl: async (name, singer, ms) => {
    QM_CALLS.push({ name, singer, ms })
    return QM_MODE === 'hit' ? QM_URL : ''
  },
  // 封面探针：与真实 media._probeImage 同判据（2xx + image/* + 图片魔数）
  _probeImage: async (url, ms) => {
    const kind = coverKindOf(url)
    if (kind === '404') return { ok: false, why: 'HTTP 404' }
    if (kind === 'octet') return { ok: false, why: 'Content-Type 不是图片（application/octet-stream）' }
    return { ok: true, why: '', type: 'jpeg', size: 4096, url: String(url).replace(/^http:/i, 'https:') }
  },
}
let NO_CRED = false
const fakeBotCred = {
  resolve: async () => NO_CRED ? { ok: false, err: '没有凭据' } : ({ ok: true, bound: true, cred: { appId: 'APP1', secret: 'SEC1' } }),
  run: async (gate, fn) => gate.ok ? ({ ok: true, value: await fn() }) : ({ ok: false, err: gate.err }),
}
function inject(p, obj) {
  const m = new Module(p, module)
  m.filename = p; m.loaded = true; m.exports = obj
  require.cache[p] = m
}
function fresh(p) { try { delete require.cache[require.resolve(p)] } catch (_) {} }
function compile(src, file) {
  const m = new Module(file, module)
  m.filename = file
  m.paths = Module._nodeModulePaths(path.dirname(file))
  m._compile(src, file)
  return m.exports
}
function installFakes(mediaModule) {
  for (const k of Object.keys(P)) fresh(P[k])
  inject(P.qq, fakeQQ); inject(P.daily, fakeDaily); inject(P.feeds, fakeFeeds)
  inject(P.botCred, fakeBotCred)
  if (mediaModule) inject(P.media, mediaModule)
}
function makeDb() {
  const logs = []
  const coll = name => ({
    insertOne: async d => { logs.push({ name, d }); return {} },
    updateOne: async () => ({ matchedCount: 1 }),
    findOne: async () => null,
    find: () => ({ toArray: async () => [] }),
  })
  return { coll, logs }
}
const USER = { uid: 'u1', botAppId: 'APP1' }
const SONG_ROW = {
  id: 'task_song', ownerUserId: 'u1', botAppId: 'APP1', name: '早餐音乐',
  source: { type: 'song', pool: 'search', keyword: '花好月圆', songs: [] },
  content: '', targetGroups: ['G1'], targetC2C: [], targetChannels: [],
  runCount: 0, successCount: 0, failCount: 0, channelLabels: {},
}
function modOf(src) {
  installFakes(fakeMedia)
  return src === tasksRaw ? (fresh(P.tasks), require(P.tasks)) : compile(src, P.tasks)
}
async function runBuild(src, source) {
  const mod = modOf(src)
  const hs = new Map()
  mod.regAll((name, fn) => hs.set(name, fn))
  return await hs.get('task/build')({ user: USER, payload: { source, groupIds: ['G1'], channelIds: [] }, coll: makeDb().coll })
}
async function runExecute(src, row) {
  Q.reset()
  installFakes(fakeMedia)
  const mod = src === tasksRaw ? (fresh(P.tasks), require(P.tasks)) : compile(src, P.tasks)
  return { out: await mod.executeTask(makeDb().coll, JSON.parse(JSON.stringify(row)), { trigger: 'manual' }), sends: Q.sends.slice() }
}
function noFake(o) {
  const s = JSON.stringify(o || '')
  return s.indexOf('〈') < 0 && s.indexOf('演示') < 0 && s.indexOf('example.invalid') < 0
}

// ════════════════════ B. task/build 四态 ════════════════════
console.log('\n=== B. task/build 真跑：四种状态都要能构建 ===')
;(async () => {
  SONG_MODE = 'real'; QM_MODE = 'hit'; MEDIA_CALLS.length = 0; QM_CALLS.length = 0
  const r1 = await runBuild(tasksRaw, { type: 'song', pool: 'search', keyword: '花好月圆', songs: [] })
  // task/build 外层 ok 是 HTTP 响应恒真；构建成功要看 data.preview / data.card / data.error。
  ok('B1 真曲目 + QQ音乐命中 ⇒ 构建成功（旧版在这里 100% 失败）',
    r1.data.preview !== null && r1.data.card !== null && r1.data.error === '', r1.data)
  ok('B2 卡片带「▶ 播放音乐」按钮，链接是 QQ音乐 songDetail 播放页',
    r1.data.card.buttonLabel === '▶ 播放音乐' && r1.data.card.url === QM_URL &&
    r1.data.card.hasCover === true && r1.data.card.mode === 'markdown')
  ok('B3 预览真值来自本次音源：歌名 / 歌手 / 时长 / 封面（http→https）',
    r1.data.preview.list[0].indexOf('花好月圆') >= 0 && r1.data.preview.sub.indexOf('民乐团') >= 0 &&
    r1.data.preview.dur === '3:34' && r1.data.preview.thumbs[0] === 'https://p1.music.126.net/cover.jpg' &&
    noFake(r1.data.preview))
  ok('B4 正文刻意不写裸链；歌名 + 歌手交给 QQ音乐真命中',
    MEDIA_CALLS[0].type === 'audio' && MEDIA_CALLS[0].keyword === '花好月圆' &&
    QM_CALLS[0].name === '花好月圆' && QM_CALLS[0].singer === '民乐团' && QM_CALLS[0].ms === 2500 &&
    r1.data.text.indexOf('http') < 0 && r1.data.text.indexOf('花好月圆') >= 0)

  SONG_MODE = 'real'; QM_MODE = 'miss'
  const r2 = await runBuild(tasksRaw, { type: 'song', pool: 'search', keyword: '花好月圆', songs: [] })
  ok('B5 真曲目但没匹配到 QQ音乐版本 ⇒ 仍可发送，出无按钮卡片',
    r2.ok === true && r2.data.card.buttonLabel === '' && r2.data.card.url === '' &&
    r2.data.preview.badge === '真实曲目 · 无播放入口')
  ok('B6 无按钮时如实说明，绝不用搜索页凑死链',
    r2.data.text.indexOf('没匹配到 QQ音乐版本') >= 0 &&
    r2.data.text.indexOf('ryqq/search') < 0 &&
    r2.data.preview.note.indexOf('不挂播放按钮') >= 0 && noFake(r2.data.preview))

  SONG_MODE = 'mock'; QM_MODE = 'miss'
  const r3 = await runBuild(tasksRaw, { type: 'song', pool: 'search', keyword: '轻音乐', songs: [] })
  ok('B7 音源只回演示数据 ⇒ 拒绝采用演示曲目，仍按关键词发出（不再整条失败）',
    r3.ok === true && r3.data.preview.badge === '未匹配到曲目' &&
    r3.data.text.indexOf('轻音乐') >= 0 && r3.data.text.indexOf('演示') < 0 &&
    r3.data.text.indexOf('example.invalid') < 0)
  ok('B8 演示态不编造歌手 / 封面 / 播放按钮，且 note 逐字说明原因',
    r3.data.preview.sub === '' && r3.data.preview.thumbs.length === 0 &&
    r3.data.card.buttonLabel === '' && r3.data.card.hasCover === false &&
    r3.data.preview.note.indexOf('演示数据') >= 0)

  SONG_MODE = 'empty'; QM_MODE = 'hit'
  const r4 = await runBuild(tasksRaw, { type: 'song', pool: 'search', keyword: '猫和老鼠', songs: [] })
  ok('B9 音源 0 结果（用户截图关键词）⇒ 仍可发送；QQ音乐独立命中时给播放按钮',
    r4.ok === true && r4.data.text.indexOf('猫和老鼠') >= 0 &&
    r4.data.card.buttonLabel === '▶ 播放音乐' && r4.data.card.url === QM_URL &&
    r4.data.preview.note.indexOf('不编造') >= 0)

  SONG_MODE = 'throw'; QM_MODE = 'miss'
  const r5 = await runBuild(tasksRaw, { type: 'song', pool: 'search', keyword: '轻音乐', songs: [] })
  ok('B10 音源模块直接抛异常 ⇒ 不冒泡崩溃，仍按关键词发纯文本卡',
    r5.ok === true && r5.data.text.indexOf('轻音乐') >= 0 && r5.data.card.buttonLabel === '')

  const r6 = await runBuild(tasksRaw, { type: 'song', pool: 'search', keyword: '', songs: [] })
  ok('B11 关键词和 mid 都没填 ⇒ 如实失败（不凭空造一首歌）',
    r6.data.preview === null && r6.data.card === null && r6.data.error.indexOf('歌名关键词') >= 0, r6.data)

  // 2026-12-13：封面可用性预检（修「手机端卡片图片一直加载失败」）
  // 真实故障：咪咕封面 https://d.musicapp.migu.cn/... 返回 content-type: application/octet-stream
  //          且 URL 无扩展名 —— 浏览器能显示，QQ 手机端按 URL 下载后判不出类型 ⇒ 显示「加载失败」。
  SONG_MODE = 'badcover'; QM_MODE = 'hit'
  const rb = await runBuild(tasksRaw, { type: 'song', pool: 'search', keyword: '晚安', songs: [] })
  ok('B13c 封面 Content-Type 不是图片 ⇒ 剔除该封面，出无封面卡（内容照发，绝不发必然加载失败的图）',
    rb.ok === true && rb.data.error === '' &&
    rb.data.card.hasCover === false && rb.data.preview.thumbs.length === 0 &&
    noFake(rb.data.preview),
    { thumbs: rb.data.preview && rb.data.preview.thumbs, hasCover: rb.data.card && rb.data.card.hasCover, note: rb.data.preview && rb.data.preview.note })
  ok('B13d 封面被剔除时如实说明原因（不静默丢图）',
    rb.data.preview.note.indexOf('封面') >= 0 || rb.data.preview.media.indexOf('无封面') >= 0,
    { note: rb.data.preview.note, media: rb.data.preview.media })

  SONG_MODE = 'real'
  const r7 = await runBuild(tasksRaw, { type: 'song', pool: 'manual', keyword: '', songs: [{ mid: '0039MnYb0qxYhV', name: 'x' }] })
  ok('B12 只填 mid 且接口恒 MOCK ⇒ 如实失败，不把 example.invalid 当直链发出',
    r7.data.preview === null && r7.data.error.indexOf('未接通 / MOCK') >= 0 && r7.data.text === '', r7.data)

  SONG_MODE = 'real'; QM_MODE = 'hit'
  const r8 = await runBuild(tasksRaw, { type: 'song', pool: 'search', keyword: '花好月圆', intro: '早上好', songs: [] })
  ok('B13 随歌附言保留，且不因此多出一条裸链',
    r8.ok === true && r8.data.text.indexOf('早上好') >= 0 && r8.data.text.indexOf('http') < 0)

  // ════════════════════ C. executeTask 真发 ════════════════════
  console.log('\n=== C. executeTask 真跑（假 QQ，不发任何真实消息）===')
  SONG_MODE = 'real'; QM_MODE = 'hit'; NO_CRED = false
  const c1 = await runExecute(tasksRaw, SONG_ROW)
  ok('C1 早餐音乐真的发出去了（旧版 built.ok=false ⇒ sent=0）',
    c1.out.ok === true && c1.out.sent === 1 && c1.sends.length === 1 &&
    c1.out.results[0].mode === 'card', { ok: c1.out.ok, sent: c1.out.sent })
  ok('C2 实际 payload 是 msg_type=2 Markdown + keyboard，按钮 data 为播放页',
    (() => {
      const b = c1.sends[0].body
      return typeof b === 'object' && b.content === '' && b.markdown &&
        b.markdown.indexOf('**《花好月圆》 - 民乐团**') >= 0 &&
        b.markdown.indexOf('![封面 #300px #300px]') >= 0 &&
        b.keyboard && b.keyboard.content.rows[0].buttons[0].action.data === QM_URL &&
        b.markdown.indexOf(QM_URL) < 0   // 播放链接只收进按钮，正文不写裸链（封面图本身是 https）
    })(), c1.sends[0].body)

  SONG_MODE = 'real'; QM_MODE = 'miss'
  const c2 = await runExecute(tasksRaw, SONG_ROW)
  ok('C3 没匹配到播放入口时仍发送无按钮卡（keyboard=null，不是死链）',
    c2.out.ok === true && c2.sends.length === 1 &&
    typeof c2.sends[0].body === 'object' && c2.sends[0].body.keyboard === null &&
    c2.sends[0].body.markdown.indexOf('ryqq/songDetail') < 0)

  SONG_MODE = 'mock'; QM_MODE = 'miss'
  const c3 = await runExecute(tasksRaw, SONG_ROW)
  ok('C4 音源全挂时也发得出（纯文本卡），不再一条都发不出去',
    c3.out.ok === true && c3.sends.length === 1 && c3.out.sent === 1,
    { ok: c3.out.ok, sent: c3.out.sent })

  SONG_MODE = 'real'; QM_MODE = 'hit'
  const c4 = await runExecute(tasksRaw, Object.assign({}, SONG_ROW, { targetGroups: [], targetC2C: ['U1'] }))
  ok('C5 单聊目标走 markdown 超链接（c2c 不支持 keyboard）',
    c4.out.ok === true && c4.sends.length === 1 && c4.sends[0].kind === 'c2c' &&
    c4.sends[0].msgType === 'markdown' &&
    String(c4.sends[0].body).indexOf('[▶ 播放音乐](' + QM_URL + ')') >= 0)

  NO_CRED = true
  const c5 = await runExecute(tasksRaw, SONG_ROW)
  ok('C6 缺凭据 fail-closed：一条都不发、不假报成功',
    c5.out.ok === false && c5.sends.length === 0)
  NO_CRED = false

  // ════════════════════ D. resolveQQMusicUrl 真跑 ════════════════════
  console.log('\n=== D. media.js 播放入口真跑（假 fetch）===')
  const realFetch = globalThis.fetch
  function compileMedia(src, fetchImpl) {
    globalThis.fetch = fetchImpl
    installFakes(null)
    fresh(P.media)
    return compile(src, P.media)
  }
  const fakeRes = j => ({ ok: true, json: async () => j })
  const qqList = [
    { songname: '花好月圆（Live）', singer: [{ name: '别人' }], songmid: 'LIVE001' },
    { songname: '花好月圆', singer: [{ name: '民乐团' }], songmid: '001fwRAq4SzVo5' },
  ]
  let m1 = compileMedia(mediaRaw, async () => fakeRes({ data: { song: { list: qqList } } }))
  ok('D1 命中「歌名 + 歌手」最贴近的一条 ⇒ 返回 songDetail 播放页',
    (await m1.resolveQQMusicUrl('花好月圆', '民乐团', 2500)) === QM_URL)
  let seen = ''
  const m2 = compileMedia(mediaRaw, async (url, init) => {
    seen = String(url) + '|' + JSON.stringify({ signal: !!(init && init.signal) })
    return fakeRes({ data: { song: { list: qqList } } })
  })
  const d2Url = await m2.resolveQQMusicUrl('花好月圆', '民乐团', 2500)
  ok('D2 搜索 API 用极简参数且带超时信号（多塞参数会被风控返 0 条）',
    d2Url === QM_URL && seen.indexOf('search_for_qq_cp?w=') >= 0 &&
    seen.indexOf('format=json&p=1&n=5') >= 0 && seen.indexOf('catZhida') < 0 &&
    seen.indexOf('new_json') < 0 && seen.indexOf('"signal":true') >= 0, seen)
  let m3 = compileMedia(mediaRaw, async () => fakeRes({ data: { song: { list: [{ songname: '别的歌' }] } } }))
  ok('D3 没拿到 songmid ⇒ 返回空串（不给死链）', (await m3.resolveQQMusicUrl('无此歌', '', 2500)) === '')
  let m4 = compileMedia(mediaRaw, async () => { throw new Error('网络挂了') })
  ok('D4 fetch 抛错 ⇒ 静默返回空串，绝不阻塞发送', (await m4.resolveQQMusicUrl('花好月圆', '', 2500)) === '')
  let m5 = compileMedia(mediaRaw, async () => ({ ok: false, json: async () => ({}) }))
  ok('D5 HTTP 非 200 ⇒ 静默返回空串', (await m5.resolveQQMusicUrl('花好月圆', '', 2500)) === '')
  let m6 = compileMedia(mediaRaw, async () => fakeRes({ data: { song: { list: qqList } } }))
  ok('D6 空歌名直接返回空串，不发起请求', (await m6.resolveQQMusicUrl('', '', 2500)) === '')
  globalThis.fetch = realFetch

  // ════════════════════ E. 变异测试 ════════════════════
  console.log('\n=== E. 变异测试：改坏实现，判据必须翻红 ===')
  const badOld = tasksRaw.replace(
    "    if (!hit) degraded = (r && r.mock) ? '本次音源只返回演示数据，已拒绝采用' : '本次音源未匹配到曲目'",
    "    if (!hit || !String(hit.url || '')) return { ok: false, type: type, error: '没取到真实音源（需要播放直链）' }\n" +
    "    if (!hit) degraded = (r && r.mock) ? '本次音源只返回演示数据，已拒绝采用' : '本次音源未匹配到曲目'")
  ok('E0 变异源真的替换成功（不是空跑）', badOld !== tasksRaw)
  SONG_MODE = 'real'; QM_MODE = 'hit'
  const e1 = await runBuild(badOld, { type: 'song', pool: 'search', keyword: '花好月圆', songs: [] })
  ok('E1 恢复「播放直链必须非空」旧判据 ⇒ B1 判据翻红（正是用户截图故障）',
    !(e1.data.preview !== null && e1.data.card !== null && e1.data.error === '') &&
    e1.data.error.indexOf('直链') >= 0, { error: e1.data.error })

  // 两道防线都要拆掉才算「允许演示数据」：只拆 !r.mock 仍会被 example.invalid 过滤挡住。
  const badMock = tasksRaw
    .replace("if (r && !r.mock && Array.isArray(r.list)) {", "if (r && Array.isArray(r.list)) {")
    .replace("!/example\\.invalid/i.test(String(x.url || ''))", "true")
  ok('E1b 演示数据变异两处都替换成功',
    badMock !== tasksRaw && badMock.indexOf('if (r && Array.isArray(r.list)) {') >= 0 &&
    badMock.indexOf("return x && String(x.title || '').trim() && true") >= 0)
  SONG_MODE = 'mock'; QM_MODE = 'miss'
  const e2 = await runBuild(badMock, { type: 'song', pool: 'search', keyword: '轻音乐', songs: [] })
  ok('E2 允许演示数据当真歌 ⇒ B7 判据翻红',
    !(e2.data.preview && e2.data.preview.badge === '未匹配到曲目' && e2.data.text.indexOf('演示') < 0),
    { badge: e2.data.preview && e2.data.preview.badge, text: e2.data.text })

  const badDeadLink = mediaRaw.replace("'https://y.qq.com/n/ryqq/songDetail/' + mid", "'https://y.qq.com/n/ryqq/search?w=' + mid")
  const dm = compileMedia(badDeadLink, async () => fakeRes({ data: { song: { list: qqList } } }))
  const deadUrl = await dm.resolveQQMusicUrl('花好月圆', '民乐团', 2500)
  globalThis.fetch = realFetch
  ok('E3 播放页换成搜索页 ⇒ A3/D1 判据翻红（绝不给死链）',
    deadUrl.indexOf('ryqq/search') >= 0 &&
    !(/return mid \? \('https:\/\/y\.qq\.com\/n\/ryqq\/songDetail\/' \+ mid\) : ''/.test(stripJsComments(badDeadLink))))

  // 锚点要跟源码当前文案一致（旧文案「早餐音乐需要填…」早改成「音乐推送需要填…」，
  // 锚点没跟上 ⇒ 变异根本没生效 ⇒ E4 假红）
  const badWholeFail = tasksRaw.replace(
    "    if (!name) {\n      return { ok: false, type: type, error: '音乐推送需要填「歌名关键词」或歌曲 mid（'",
    "    if (!hit) {\n      return { ok: false, type: type, error: '音源不可用' }\n    }\n    if (!name) {\n      return { ok: false, type: type, error: '音乐推送需要填「歌名关键词」或歌曲 mid（'")
  SONG_MODE = 'mock'; QM_MODE = 'miss'
  const e4 = await runExecute(badWholeFail, SONG_ROW)
  ok('E4 音源挂了就整体失败 ⇒ C4 判据翻红（一条都发不出去）',
    !(e4.out.ok === true && e4.sends.length === 1 && e4.out.sent === 1),
    { ok: e4.out.ok, sends: e4.sends.length })

  const badNakedUrl = tasksRaw.replace("const text = lines.join('\\n')", "const text = lines.join('\\n') + (playUrl ? ('\\n' + playUrl) : '')")
  ok('E4b 裸链变异源替换成功', badNakedUrl !== tasksRaw)
  SONG_MODE = 'real'; QM_MODE = 'hit'
  const e5 = await runBuild(badNakedUrl, { type: 'song', pool: 'search', keyword: '花好月圆', songs: [] })
  ok('E5 正文写裸链 ⇒ B4 判据翻红（群里又会变一行蓝字）',
    !(e5.ok === true && e5.data.text.indexOf('http') < 0), e5.data.text)

  const badUi = pageRaw.replace("f.srcKey === 'wechatMp') && (", "f.srcKey === 'wechatMp' || f.srcKey === 'song') && (")
  ok('E6 前端恢复 song 的「媒体类型」行 ⇒ A6 判据翻红（又显示图片胶囊）',
    badUi !== pageRaw && (() => {
      const line = (badUi.match(/\(f\.srcKey === 'webSearch'[^\n]*\) && \(/) || [''])[0]
      return !(line.length > 0 && line.indexOf("'song'") < 0)
    })())

  globalThis.fetch = realFetch
  console.log('\n===============================================')
  if (fail) {
    console.log('[FAIL] 失败 ' + fail + ' 条 / 共 ' + (pass + fail) + ' 条')
    fails.forEach(f => console.log('   - ' + f))
    process.exit(1)
  }
  console.log('[PASS] 全部通过：' + pass + ' 条断言')
})().catch(e => { console.error('GUARD_CRASH ' + (e && e.stack || e)); process.exit(1) })
