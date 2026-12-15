'use strict'
/**
 * 守卫：定时内容推送「所有内容源都有两层预览」（2026-11-07）
 * ─────────────────────────────────────────────────────────────
 * 用户诉求：多媒体推送 / 早餐音乐等都要有预览，布局参考小程序
 *   miniprogram/pages/subscribe/push/index.js 的「预览推送内容」面板。
 *
 * 取证：桌面端旧版只有「预览正文（不发）」→ 一个 <pre> 纯文本框；
 *   task/build 只回 text，webSearch 写死 image（选视频/音频也发图），
 *   song 走 qqClient.getMusicUrl（桌面端恒空 / MOCK）⇒ 早餐音乐构建必失败。
 * 2026-11-07 二修：音源 search 只给 songId/封面/时长、不给播放直链，上一版把「直链非空」
 *   当成功判据 ⇒ 早餐音乐仍 100% 发不出去。改为对齐小程序云端定稿：真曲目 + QQ音乐
 *   songmid 播放按钮；拿不到 songmid 出无按钮卡；音源全挂按关键词发纯文本卡。
 *
 * 本守卫真跑（不是正则猜）：
 *   A 源码契约：两层预览 / 结构化 preview 回传 / mediaType 不被忽略 / 演示数据拒绝
 *   B 后端 task/build handler：假 media + 假 QQ + 假 daily 真跑各源，检查 preview 真值
 *   C 前端 helper：pvSkeleton 7 源示意、pvCardFromBuild 真值映射、签名
 *   D 前端方法：previewNow 成功/失败/节流、配置变更撤下过期真实内容、折叠
 *   E 变异测试：固定 image / 删 song 示意 / 失败仍保留真实态 ⇒ 判据必须翻红
 *
 * 运行：node scripts/verify-push-preview.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const Module = require('module')
// typescript 装在 desktop/node_modules 下，根 scripts/ 直接 require 不到（与既有守卫同口径）
const ts = require(path.join(path.resolve(__dirname, '..'), 'desktop', 'node_modules', 'typescript'))

const ROOT = path.resolve(__dirname, '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const PAGE_REL = 'desktop/src/pages/subscribe/SubscribePush.page.tsx'
const pageRaw = R(PAGE_REL)
const tasksRaw = R('server/src/actions/tasks.js')
const cssRaw = R('desktop/src/pages/subscribe/push.css')
const mediaRaw = R('server/src/actions/media.js')
const P = {
  qq: path.join(ROOT, 'server', 'src', 'qqClient.js'),
  daily: path.join(ROOT, 'server', 'src', 'daily.js'),
  feeds: path.join(ROOT, 'server', 'src', 'feeds.js'),
  media: path.join(ROOT, 'server', 'src', 'actions', 'media.js'),
  tasks: path.join(ROOT, 'server', 'src', 'actions', 'tasks.js'),
}

let pass = 0, fail = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 260))) }
}

// ════════════════════ A. 源码契约 ════════════════════
console.log('\n=== A. 源码契约（先断言提取数 > 0）===')
ok('A1 三个源码都读到且非空', pageRaw.length > 12000 && tasksRaw.length > 20000 && cssRaw.length > 8000,
  { page: pageRaw.length, tasks: tasksRaw.length, css: cssRaw.length })
ok('A2 前端两层预览：示意 helper + 真实 helper 都在',
  /function pvSkeleton\(/.test(pageRaw) && /function pvCardFromBuild\(/.test(pageRaw) &&
  pageRaw.indexOf('内容形态示意') >= 0 && pageRaw.indexOf('真实内容 · ') >= 0)
ok('A3 真实预览仍走 task/build（与到点执行同一构建器）', pageRaw.indexOf("'task/build'") >= 0)
ok('A4 后端每个成功分支都回传结构化 preview，失败不回传',
  (tasksRaw.match(/preview: mkPreview\(/g) || []).length >= 7 &&
  /preview: built\.ok \? \(built\.preview \|\| null\) : null/.test(tasksRaw))
ok('A5 webSearch 按 mediaType 真检索，不再写死 image',
  /const kind = \['image', 'video', 'audio'\]\.indexOf\(rawKind\)/.test(tasksRaw) &&
  /searchExternal\(kind, kw, 1\)/.test(tasksRaw))
ok('A6 演示数据一律拒绝（!r.mock / example.invalid / configured!==false）',
  /r && !r\.mock/.test(tasksRaw) && /example\\\.invalid/.test(tasksRaw) && /configured !== false/.test(tasksRaw))
ok('A7 早餐音乐有「歌名关键词 → 真实音源」路径，且前端把 keyword 传下去',
  /searchExternal\('audio', kw, 1\)/.test(tasksRaw) &&
  /pool: kw \? 'search' : 'manual', keyword: kw/.test(pageRaw) &&
  pageRaw.indexOf('data-field="songKw"') >= 0)
ok('A8 预览面板布局：目标/时间行、徽标、封面/网格、列表、折叠、媒体行、复制、拉取真实内容',
  ['psh-pv-meta', 'psh-pv-badge', 'psh-pv-thumbs', 'psh-pv-cover', 'psh-pv-list', 'psh-pv-text',
    'psh-pv-media', 'psh-pv-ops', '拉取真实内容', '可复制文本', 'psh-pv-fade']
    .every(s => pageRaw.indexOf(s) >= 0))
ok('A9 CSS 有对应 .psh-pv-* 规则且无硬编码色值',
  (cssRaw.match(/\.psh-pv-/g) || []).length >= 20 &&
  !/#([0-9a-fA-F]{3,8})\b/.test(cssRaw) && !/rgba?\(/.test(cssRaw))
ok('A10 真实预览有 15 秒预算且沙箱无 AbortSignal 时安全退化；裂图不显示破图',
  /\.timeout\(15000\)/.test(pageRaw) && /typeof AbortSignal !== 'undefined'/.test(pageRaw) &&
  pageRaw.indexOf('预览超时：外部源 15 秒未返回') >= 0 &&
  (pageRaw.match(/onError=/g) || []).length === 3)
ok('A11 后端统一挂卡片：attachCard 收口、task/build 回传 card 摘要，前端照它画 QQ 实际形态',
  /function attachCard\(/.test(tasksRaw) &&
  // 第三参 ctx 只带 botAppId/ownerUserId：预览与到点执行按同一机器人读服务密钥，
  // 不改变「内容构建唯一口径」本身，守卫随签名演进同步。
  /async function buildTaskContent\(coll, source, ctx\) \{\s*return attachCard/.test(tasksRaw) &&
  /card: built\.ok && built\.card \? \(built\.card\.summary \|\| null\) : null/.test(tasksRaw) &&
  pageRaw.indexOf('QQ 里实际显示 · Markdown 图文卡片') >= 0 &&
  (pageRaw.match(/psh-pv-qq-/g) || []).length >= 6)
ok('A12 执行器卡片优先三级降级、单聊走 markdown 超链接、MOCK 当场停',
  /mode: 'card'/.test(tasksRaw) && /mode: 'no-cover'/.test(tasksRaw) && /mode: 'text'/.test(tasksRaw) &&
  /tr\.mode === 'text' \? 'text' : 'markdown'/.test(tasksRaw) &&
  /one\.configured === false/.test(tasksRaw) && /ok3\(one\)/.test(tasksRaw))
ok('A13 旧「按文本发出」表述已随功能演进撤下，源码里不再自相矛盾',
  !/按文本发出/.test(tasksRaw) && !/按文本发出/.test(pageRaw))
ok('A14 早餐音乐改走 QQ音乐 songmid 播放页，不再把「音源直链非空」当成功判据',
  /resolveQQMusicUrl\(name, singer, 2500\)/.test(tasksRaw) &&
  /media: \{ kind: 'music', url: playUrl \}/.test(tasksRaw) &&
  !/one\.url \|\| ''/.test(tasksRaw) &&
  /const QQ_MUSIC_SEARCH_API/.test(mediaRaw))
ok('A15 拿不到 songmid 不挂按钮、绝不凑搜索页死链；音源挂了仍可发送',
  tasksRaw.indexOf('绝不给死链') >= 0 &&
  /return mid \? \('https:\/\/y\.qq\.com\/n\/ryqq\/songDetail\/' \+ mid\) : ''/.test(mediaRaw) &&
  /ok: true, type: type, text: text, media: \{ kind: 'music', url: playUrl \}/.test(tasksRaw))

// ════════════════════ 假依赖 / 真跑后端 ════════════════════
const MEDIA_CALLS = []
let MEDIA_MODE = 'real'
const QM_CALLS = []
let QM_MODE = 'hit'
const REAL_MEDIA = {
  image: {
    mock: false, sources: ['360', 'bing'],
    list: [
      { title: '猫咪一', url: 'https://img.so.com/a.jpg', thumb: 'http://img.so.com/t1.jpg' },
      { title: '猫咪二', url: 'https://img.so.com/b.jpg', thumb: 'https://img.so.com/t2.jpg' },
      { title: '猫咪三', url: 'https://img.so.com/c.jpg', thumb: 'https://img.so.com/t3.jpg' }
    ]
  },
  video: {
    mock: false, sources: ['bilibili'],
    list: [{ title: '猫和老鼠 3:26', url: 'https://www.bilibili.com/video/BV1xx', cover: 'http://i1.hdslb.com/cover.jpg', durationText: '3:26', author: 'UP主 小王' }]
  },
  audio: {
    mock: false, sources: ['netease'],
    list: [{ title: '花好月圆', artist: '民乐团', url: 'https://music.163.com/song.mp3', duration: 214, source: 'netease' }]
  }
}
const fakeMedia = {
  searchExternal: async (type, keyword, page) => {
    MEDIA_CALLS.push({ type, keyword, page })
    if (MEDIA_MODE === 'mock') {
      return { mock: true, sources: [], list: [{ title: '演示数据', url: 'https://example.invalid/mock.jpg', thumb: 'https://example.invalid/m.jpg' }] }
    }
    if (MEDIA_MODE === 'empty') return { mock: false, sources: [], list: [] }
    return JSON.parse(JSON.stringify(REAL_MEDIA[type] || { mock: true, list: [] }))
  },
  resolveQQMusicUrl: async (name, singer, ms) => {
    QM_CALLS.push({ name, singer, ms })
    return QM_MODE === 'hit' ? 'https://y.qq.com/n/ryqq/songDetail/001fwRAq4SzVo5' : ''
  },
  getSongStream: async () => ({ ok: false, error: '未安装' })
}
const p2 = n => String(n).padStart(2, '0')
const fakeDaily = {
  bjNow: () => new Date(Date.now() + 8 * 3600 * 1000),
  bjDateStr: d => d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate()),
  lunarStr: () => '十月初一',
  newsOf: async () => ({ ok: true, items: ['要闻甲', '要闻乙'] }),
  buildDaily: async () => ({ text: '🌅 早安，今日晴 18℃\n· 要闻甲', modules: ['date'], template: 'simple', sections: [] })
}
const fakeFeeds = { rssFeedItems: async () => ({ items: [{ title: '公众号文章甲', url: 'https://mp.weixin.qq.com/s/aaa' }], reason: '' }) }
const fakeQQ = {
  getMusicUrl: async () => ({ ok: true, configured: false, data: { url: 'https://example.invalid/mock.mp3' }, note: 'MOCK' }),
  sendGroupMessage: async () => ({ ok: true, configured: false, data: {} })
}
function inject(file, exportsObj) {
  const m = new Module(file, module)
  m.filename = file; m.loaded = true; m.exports = exportsObj
  require.cache[file] = m
}
function fresh(file) { try { delete require.cache[require.resolve(file)] } catch (_) {} }
function installFakes() {
  inject(P.qq, fakeQQ); inject(P.daily, fakeDaily); inject(P.feeds, fakeFeeds); inject(P.media, fakeMedia)
  fresh(P.tasks)
}
function compileTasks(src) {
  const m = new Module(P.tasks, module)
  m.filename = P.tasks
  m.paths = Module._nodeModulePaths(path.dirname(P.tasks))
  m._compile(src, P.tasks)
  return m.exports
}
function handlersOf(mod) {
  const hs = new Map()
  mod.regAll((name, fn) => hs.set(name, fn))
  return hs
}
const USER = { uid: 'u_1', botAppId: '1903408736' }
const fakeColl = () => ({ findOne: async () => null })
async function build(mod, source) {
  const h = handlersOf(mod).get('task/build')
  const res = await h({ user: USER, payload: { source, groupIds: ['G1'], channelIds: [] }, coll: fakeColl })
  return res
}
function noFake(s) {
  const t = JSON.stringify(s || '')
  return t.indexOf('〈') < 0 && t.indexOf('演示') < 0 && t.indexOf('example.invalid') < 0
}

console.log('\n=== B. 后端 task/build 真跑：preview 是真值，不是编的 ===')
;(async () => {
  installFakes()
  const M = require(P.tasks)
  const H = handlersOf(M)
  ok('B1 regAll 真注册出 task/build（不是空跑）', typeof H.get('task/build') === 'function', H.size)

  MEDIA_MODE = 'real'; MEDIA_CALLS.length = 0
  const img = await build(M, { type: 'webSearch', keyword: '猫咪', mediaType: 'image', count: 3 })
  ok('B2 图片：真检索 image、3 张真实缩略图升 https、正文含真实链接',
    MEDIA_CALLS[0].type === 'image' && img.ok && img.data.preview.thumbs.length === 3 &&
    img.data.preview.mode === 'grid' && img.data.preview.thumbs.every(u => /^https:/.test(u)) &&
    img.data.text.indexOf('https://img.so.com/a.jpg') >= 0)
  ok('B3 图片：预览字段无占位/演示字样，媒体行如实写「Markdown 图文卡片」',
    noFake(img.data.preview) && img.data.preview.media.indexOf('Markdown 图文卡片') >= 0 &&
    img.data.preview.badge.indexOf('真实搜索') >= 0)

  MEDIA_MODE = 'real'; MEDIA_CALLS.length = 0
  const vid = await build(M, { type: 'webSearch', keyword: '猫和老鼠', mediaType: 'video', count: 1 })
  ok('B4 视频：真的按 video 检索（不是偷偷发图片），封面/时长/播放角标来自真实结果',
    MEDIA_CALLS[0].type === 'video' && vid.ok &&
    vid.data.preview.dur === '3:26' && vid.data.preview.overlay === '▶' &&
    vid.data.preview.thumbs[0] === 'https://i1.hdslb.com/cover.jpg' &&
    vid.data.text.indexOf('bilibili.com/video/BV1xx') >= 0)

  MEDIA_MODE = 'real'; MEDIA_CALLS.length = 0
  const aud = await build(M, { type: 'webSearch', keyword: '轻音乐', mediaType: 'audio', count: 1 })
  ok('B5 音频：按 audio 检索，歌手/来源/时长都是真值',
    MEDIA_CALLS[0].type === 'audio' && aud.ok &&
    aud.data.preview.sub.indexOf('民乐团') >= 0 && aud.data.preview.badge.indexOf('音频') >= 0 &&
    aud.data.preview.overlay === '🎵' &&
    aud.data.text.indexOf('music.163.com/song.mp3') >= 0)

  MEDIA_MODE = 'mock'
  const mocked = await build(M, { type: 'webSearch', keyword: '猫咪', mediaType: 'image', count: 3 })
  ok('B6 外部源只给演示数据 ⇒ 构建失败且不回传 preview（不拿假图冒充真实内容）',
    mocked.data.error.indexOf('演示数据') >= 0 && mocked.data.preview === null && mocked.data.text === '')
  MEDIA_MODE = 'empty'
  const empty = await build(M, { type: 'webSearch', keyword: '猫咪', mediaType: 'video', count: 1 })
  ok('B7 检索成功但 0 结果 ⇒ 如实失败（不是「今天没内容」）',
    empty.data.error.indexOf('未取到真实结果') >= 0 && empty.data.preview === null)

  MEDIA_MODE = 'real'; MEDIA_CALLS.length = 0; QM_MODE = 'hit'; QM_CALLS.length = 0
  const song = await build(M, { type: 'song', pool: 'search', keyword: '花好月圆', songs: [] })
  ok('B8 早餐音乐：真曲目 + QQ音乐命中 ⇒ 卡片带播放按钮、正文无裸链、预览是真值',
    MEDIA_CALLS[0].type === 'audio' && song.ok &&
    song.data.preview.list[0].indexOf('花好月圆') >= 0 && song.data.preview.sub.indexOf('民乐团') >= 0 &&
    song.data.preview.dur === '3:34' && song.data.preview.overlay === '🎵' &&
    song.data.card.buttonLabel === '▶ 播放音乐' &&
    song.data.card.url.indexOf('y.qq.com/n/ryqq/songDetail/') >= 0 &&
    QM_CALLS[0].name === '花好月圆' && song.data.text.indexOf('http') < 0 && noFake(song.data.preview))
  MEDIA_MODE = 'mock'; QM_MODE = 'miss'
  const songMock = await build(M, { type: 'song', pool: 'search', keyword: '花好月圆', songs: [] })
  ok('B9 早餐音乐：音源只给演示数据 ⇒ 不采用演示曲目，仍按关键词发无按钮卡并如实说明',
    songMock.ok && songMock.data.preview.badge === '未匹配到曲目' &&
    songMock.data.preview.note.indexOf('演示数据') >= 0 &&
    songMock.data.text.indexOf('花好月圆') >= 0 && songMock.data.text.indexOf('example.invalid') < 0 &&
    songMock.data.card.buttonLabel === '' && songMock.data.preview.thumbs.length === 0 &&
    songMock.data.preview.sub === '' && songMock.data.preview.list[0].indexOf('演示歌手') < 0)
  MEDIA_MODE = 'real'
  const songMid = await build(M, { type: 'song', pool: 'manual', songs: [{ mid: '0039MnYb0qxYhV', name: 'x' }] })
  ok('B10 只填 mid 且 QQ 返回 MOCK ⇒ 失败（不把 example.invalid 当直链发出）',
    songMid.data.error.indexOf('未接通 / MOCK') >= 0 && songMid.data.text === '')

  const direct = await build(M, { type: 'direct', url: 'http://cdn.example.com/a.jpg', kind: 'image', title: '我的图' })
  ok('B11 指定媒体：图片直链成为真实缩略图（http→https），标题来自用户填写',
    direct.ok && direct.data.preview.title.indexOf('我的图') >= 0 &&
    direct.data.preview.thumbs[0] === 'https://cdn.example.com/a.jpg' &&
    direct.data.preview.media.indexOf('Markdown 图文卡片') >= 0)
  const news = await build(M, { type: 'news', count: 2, keywords: [] })
  ok('B12 新闻：逐条列表与正文同源（真实要闻，不是 〈标题〉）',
    news.ok && news.data.preview.list.length === 2 && news.data.preview.list[0] === '要闻甲' &&
    news.data.text.indexOf('要闻甲') >= 0 && noFake(news.data.preview))
  const report = await build(M, { type: 'dailyReport', modules: ['date'], template: 'simple', city: '北京', label: '每日早报' })
  ok('B13 早报：正文来自真实构建器，body 擦掉 markdown 标记',
    report.ok && report.data.preview.body.indexOf('早安，今日晴') >= 0 &&
    report.data.preview.body.indexOf('**') < 0 && report.data.preview.title === '每日早报')
  const text = await build(M, { type: 'text', content: '今天 {date} 浇水' })
  ok('B14 自定义文本：预览就是用户原文（变量已替换）',
    text.ok && text.data.preview.body.indexOf('浇水') >= 0 && noFake(text.data.preview))
  const rss = await build(M, { type: 'wechatMp', feedUrl: 'https://x/feed.xml', count: 1 })
  ok('B15 公众号源：逐条标题来自真实 RSS 条目',
    rss.ok && rss.data.preview.list[0] === '公众号文章甲')

  // ════════════════════ 前端 vm 真跑 ════════════════════
  console.log('\n=== C. 前端 helper 真跑（ts.transpileModule → vm）===')
  const js = ts.transpileModule(pageRaw, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const API_CALLS = []
  let API_HANDLER = async () => ({ ok: true, data: {} })
  const stubs = {
    react: { createElement: h, Fragment: 'fragment', default: { createElement: h } },
'@/components/Icon': { Ico: () => null, iconNode: () => null },
    '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
    '@/wx/page-runtime': { Page: spec => spec },
    '@/wx': { wx: { showModal: async () => ({ confirm: false }) } },
    '@/lib/api': {
      call: async (action, payload) => { API_CALLS.push({ action, payload }); return API_HANDLER(action, payload) },
      callAuto: async () => ({ ok: true, ran: true })
    },
    '@/data/daily-modules': {
      pushCapsuleSources: () => [{ key: 'webSearch', label: '网上搜索', icon: 'search' }],
      taskSourceDef: k => ({ key: k, label: String(k), icon: 'news', desc: '说明', mediaTypes: [{ key: 'image', label: '图片', icon: 'image' }] }),
      PUSH_REPEAT: [{ label: '每天', val: null }, { label: '工作日', val: [1, 2, 3, 4, 5] }, { label: '周末', val: [6, 7] }, { label: '自定义', val: [] }],
      PUSH_COUNTS: [{ label: '3 条', val: 3 }], PUSH_WEB_IMG_COUNTS: [{ label: '1 张', val: 1 }],
      WEEK_FULL: ['日', '一', '二', '三', '四', '五', '六'], autoReportLabel: () => '每日早报'
    },
    './shared': {
      SubNav: () => null, loadTargetOptions: async () => ({ groups: [], channels: [] }),
      targetFromQuery: () => ({ pushTargetType: 'group', pushTargetId: '' }),
      targetLabelOf: () => '未选择', go: () => {}, fmtTime: () => '11-07 11:21'
    },
    // 「全部群聊 / 全部私聊」哨兵（页面自 2026-11 起从 subscribeConfig 引入）：
    // 这里只给与本守卫无关的纯函数桩，真值另有 verify-subscribe-all-targets 真跑覆盖。
    './subscribeConfig': {
      ALL_TARGET_KEY: '__all__',
      allTargetLabel: t => (t === 'c2c' ? '全部私聊' : '全部群聊'),
      isAllTarget: id => String(id == null ? '' : id).trim() === '__all__',
      withAllOption: list => list
    },
    './push.css': {}
  }
  function runPage(source) {
    const sandbox = {
      exports: {}, module: { exports: {} }, console,
      require: name => {
        if (Object.prototype.hasOwnProperty.call(stubs, name)) return stubs[name]
        throw new Error('未打桩的模块: ' + name)
      },
      setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math,
      navigator: { clipboard: { writeText: async () => {} } }
    }
    vm.runInNewContext(source + '\n;var __PVH = { pvSkeleton, pvCardFromBuild, pvSigOf, pvBodyLong, pvMdPlain, pvTargetsText, pvTimeText }; module.exports.__H = __PVH; exports.__H = __PVH;',
      sandbox, { filename: 'SubscribePush.page.tsx' })
    // TS 编译成 CJS 后页面挂在 exports（与 module.exports 是两个对象），两处都写 helper 再合并
    return Object.assign({}, sandbox.module.exports, sandbox.exports)
  }
  const EX = runPage(js)
  const spec = EX.SubscribePushPage
  const HELP = EX.__H
  ok('C1 页面与 helper 都真导出（不是只 grep 到函数名）',
    !!spec && typeof HELP.pvSkeleton === 'function' && typeof HELP.pvCardFromBuild === 'function' && Object.keys(spec).length >= 20,
    Object.keys(spec || {}).length)

  const KEYS = ['dailyReport', 'news', 'webSearch', 'song', 'direct', 'wechatMp', 'text']
  const skeletons = KEYS.map(k => HELP.pvSkeleton(Object.assign({}, spec.data.form, { srcKey: k })))
  ok('C2 7 类源示意卡都有标题 / 形态说明 / 占位文案，且一律 real=false',
    skeletons.length === 7 && skeletons.every(c => c.real === false && c.title && c.body && c.ph && c.phIcon))
  ok('C3 音乐示意卡按关键词命名（不再写死「早餐音乐」）且写明「不是语音条」，不留空白',
    (() => {
      const c = HELP.pvSkeleton({ srcKey: 'song', songKw: '轻音乐', midList: '', mediaKind: 'image', kw: '', count: 1, modules: [], content: '' })
      const d = HELP.pvSkeleton({ srcKey: 'song', songKw: '', midList: '', mediaKind: 'image', kw: '', count: 1, modules: [], content: '' })
      return c.title.indexOf('轻音乐') >= 0 && c.title.indexOf('早餐音乐') < 0 &&
        c.body.indexOf('不是语音条') >= 0 && c.body.indexOf('真实音源') >= 0 &&
        d.title.indexOf('音乐推送') >= 0 && d.body.indexOf('不是语音条') >= 0
    })())
  ok('C4 网上搜索三种媒体类型各有独立形态说明',
    ['image', 'video', 'audio'].every(mt => {
      const c = HELP.pvSkeleton({ srcKey: 'webSearch', mediaKind: mt, kw: '猫', count: 3, songKw: '', midList: '', modules: [], content: '' })
      return c.title.indexOf(mt === 'image' ? '图片' : (mt === 'video' ? '视频' : '音频')) >= 0 &&
        c.body.indexOf('Markdown 图文卡片') >= 0 && c.ph.length > 0
    }))
  ok('C5 自定义文本示意卡直接显示用户填的正文（不是占位）',
    HELP.pvSkeleton({ srcKey: 'text', content: '今晚八点群活动', mediaKind: 'image', kw: '', songKw: '', midList: '', count: 1, modules: [] }).body.indexOf('今晚八点群活动') >= 0)
  const realCard = HELP.pvCardFromBuild(vid)
  ok('C6 真实卡只映射后端 preview：标题/封面/时长/角标/媒体行一一对应，real=true',
    realCard.real === true && realCard.title.indexOf('视频') >= 0 &&
    realCard.thumbs[0] === 'https://i1.hdslb.com/cover.jpg' && realCard.dur === '3:26' &&
    realCard.overlay === '▶' && realCard.media.indexOf('Markdown 图文卡片') >= 0 && noFake(realCard))
  const legacy = HELP.pvCardFromBuild({ data: { text: '# 标题\n\n![封面](https://x/a.jpg)\n[链接](https://x/b)' } })
  ok('C7 旧后端无 preview 时从正文兜底（取标题 + markdown 图片，不编封面）',
    legacy.title.indexOf('标题') >= 0 && legacy.thumbs[0] === 'https://x/a.jpg' && legacy.body.indexOf('![') < 0)
  ok('C8 配置签名随内容源/关键词/媒体类型/目标变化',
    (() => {
      const base = { form: { srcKey: 'webSearch', kw: '猫', mediaKind: 'image' }, tType: 'group', tId: 'G1', repeatIdx: 0 }
      const a = HELP.pvSigOf(base)
      const b = HELP.pvSigOf(Object.assign({}, base, { form: Object.assign({}, base.form, { mediaKind: 'video' }) }))
      const c = HELP.pvSigOf(Object.assign({}, base, { tId: 'G2' }))
      return a !== b && a !== c
    })())
  ok('C9 目标/时间文案来自当前表单与候选（不是写死的 1 个群 10:00）',
    HELP.pvTargetsText({ tType: 'channel', tId: 'C1', channels: [{ id: 'C1', name: '公告频道' }], groups: [] }).indexOf('公告频道') >= 0 &&
    HELP.pvTimeText({ repeatIdx: 1, form: { weekdays: [], hour: '7', minute: '5' } }).indexOf('07:05') >= 0)
  const qqCard = HELP.pvCardFromBuild(vid)
  ok('C10 真实卡把后端 card 摘要映射成 QQ 里实际显示的五要素（不本地重排版）',
    qqCard.card.mode === 'markdown' && qqCard.card.head.indexOf('视频') >= 0 &&
    qqCard.card.cover === 'https://i1.hdslb.com/cover.jpg' &&
    qqCard.card.buttonLabel.indexOf('打开视频') >= 0 &&
    qqCard.card.url.indexOf('bilibili.com') >= 0 && qqCard.card.hasCover === true,
    qqCard.card)
  ok('C11 示意态也有同形 card 字段（渲染期不会因缺字段崩整棵树）',
    HELP.pvSkeleton({ srcKey: 'text', content: '甲', mediaKind: 'image', kw: '', songKw: '', midList: '', count: 1, modules: [] }).card &&
    HELP.pvSkeleton({ srcKey: 'text', content: '甲', mediaKind: 'image', kw: '', songKw: '', midList: '', count: 1, modules: [] }).card.head === '')

  // ════════════════════ D. 前端方法真跑 ════════════════════
  console.log('\n=== D. previewNow / 配置变更 / 折叠 真跑 ===')
  function fakeThis(over) {
    const patches = []
    const f = Object.assign({}, spec.data.form, over && over.form)
    const data = Object.assign({}, spec.data, over, { form: f })
    const t = Object.assign({}, spec, {
      data, patches,
      setData(patch) {
        patches.push(patch)
        Object.keys(patch).forEach(k => {
          if (k.indexOf('form.') === 0) data.form[k.slice(5)] = patch[k]
          else data[k] = patch[k]
        })
      }
    })
    return t
  }
  API_CALLS.length = 0
  API_HANDLER = async () => vid
  const t1 = fakeThis({ tId: 'G1', groups: [{ id: 'G1', name: '测试群' }] })
  await spec.previewNow.call(t1)
  ok('D1 成功：拉取真实内容 → pvReal=true、卡片来自后端真值、正文留档、面板展开',
    API_CALLS.length === 1 && API_CALLS[0].action === 'task/build' &&
    t1.data.pvReal === true && t1.data.pvCard.real === true && t1.data.pvCard.dur === '3:26' &&
    t1.data.pvAt.length === 5 && t1.data.preview.text === vid.data.text && t1.data.pvOpen === true)
  ok('D2 成功：没有残留错误 / 过期提示，且带时间戳（未发送）',
    !t1.data.pvErr && !t1.data.pvTip && t1.data.pvSig === HELP.pvSigOf(t1.data) && t1.data.pvLastAt > 0)

  const t2 = fakeThis({ tId: 'G1', pvReal: true, pvLastAt: Date.now(), pvSig: HELP.pvSigOf(fakeThis({ tId: 'G1' }).data) })
  API_CALLS.length = 0
  await spec.previewNow.call(t2)
  ok('D3 同配置 20 秒内重复点击被节流（外部源限流，不发第二次请求）', API_CALLS.length === 0)

  API_CALLS.length = 0
  API_HANDLER = async () => ({ ok: true, data: { text: '', error: '音源不可用：web-music-api 未安装', sourceType: 'song' } })
  const t3 = fakeThis({ tId: 'G1', pvOpen: true })
  const skelBefore = t3.data.pvCard.title
  await spec.previewNow.call(t3)
  ok('D4 构建失败：撤下真实态、保留示意卡、错误原因逐字写进面板',
    t3.data.pvReal === false && t3.data.pvCard.real === false && t3.data.pvCard.title === skelBefore &&
    t3.data.pvErr.indexOf('音源不可用') >= 0 && t3.data.pvTip.indexOf('保留内容形态示意') >= 0)
  API_HANDLER = async () => ({ ok: false, message: '后端未启动' })
  const t3b = fakeThis({ tId: 'G1' })
  await spec.previewNow.call(t3b)
  ok('D5 请求级失败同样不静默、不假绿', t3b.data.pvErr.indexOf('后端未启动') >= 0 && t3b.data.pvReal === false)

  const t4 = fakeThis({ tId: 'G1', pvReal: true, pvAt: '11:21', pvCard: realCard, form: { srcKey: 'webSearch', mediaKind: 'image' } })
  spec.pickMediaKind.call(t4, { currentTarget: { dataset: { key: 'video' } } })
  ok('D6 改媒体类型后过期真实内容立刻撤下，回到示意并提示重新获取',
    t4.data.form.mediaKind === 'video' && t4.data.pvReal === false && t4.data.pvCard.real === false &&
    t4.data.pvCard.title.indexOf('视频') >= 0 && t4.data.pvTip.indexOf('配置已改') >= 0)
  const t5 = fakeThis({ tId: 'G1', pvReal: true, pvCard: realCard })
  spec.onField.call(t5, { target: { dataset: { field: 'kw' }, value: '新关键词' } })
  ok('D7 改关键词同样撤下真实内容（不会照着旧内容核对）',
    t5.data.form.kw === '新关键词' && t5.data.pvReal === false && t5.data.pvCard.real === false)
  const t6 = fakeThis({ pvOpen: true, pvBodyOpen: false })
  spec.togglePreview.call(t6); spec.togglePreviewBody.call(t6)
  ok('D8 收起 / 展开全文两个开关各自生效', t6.data.pvOpen === false && t6.data.pvBodyOpen === true)
  const t7 = fakeThis({ form: { srcKey: 'song', songKw: '花好月圆', midList: 'm1,m2' } })
  const src7 = spec.buildSource.call(t7)
  ok('D9 早餐音乐 buildSource 同时带 keyword 与 songs（预览与保存同一口径）',
    src7.type === 'song' && src7.keyword === '花好月圆' && src7.songs.length === 2 && src7.pool === 'search')
  API_HANDLER = async () => ({ ok: false, message: '已停止生成' })
  const t9 = fakeThis({ tId: 'G1' })
  await spec.previewNow.call(t9)
  ok('D10 外部源超时被中断时如实报「预览超时」，不伪装成成功也不一直转圈',
    t9.data.pvErr.indexOf('预览超时') >= 0 && t9.data.previewing === false && t9.data.pvReal === false)

  // ════════════════════ E. 变异测试（守卫自身有牙齿）════════════════════
  console.log('\n=== E. 变异测试：改坏实现，判据必须翻红 ===')
  const badTasks = tasksRaw.replace("await require('./media').searchExternal(kind, kw, 1)",
    "await require('./media').searchExternal('image', kw, 1)")
  ok('E1 变异源真的替换成功（不是空跑）', badTasks !== tasksRaw && badTasks.indexOf("searchExternal('image', kw, 1)") >= 0)
  installFakes()
  MEDIA_MODE = 'real'; MEDIA_CALLS.length = 0
  const badVid = await build(compileTasks(badTasks), { type: 'webSearch', keyword: '猫和老鼠', mediaType: 'video', count: 1 })
  ok('E2 把 mediaType 固定回 image ⇒ B4 判据立刻翻红（视频不再按 video 检索）',
    !(MEDIA_CALLS[0].type === 'video' && badVid.data.preview.dur === '3:26'), MEDIA_CALLS[0])

  // 编译后是 `}\n    else if (key === 'song') {`（TS 重排了空白），按唯一条件串替换
  const badJs = js.replace("key === 'song'", "key === '__never__'")
  const badEx = runPage(badJs)
  const badSong = badEx.__H.pvSkeleton({ srcKey: 'song', songKw: '轻音乐', midList: '', mediaKind: 'image', kw: '', count: 1, modules: [], content: '' })
  ok('E3 删掉 song 示意分支 ⇒ C3 判据翻红（不是所有源都能预览）',
    badJs !== js && badJs.indexOf("key === '__never__'") >= 0 &&
    !(badSong.title.indexOf('早餐音乐') >= 0 && badSong.body.indexOf('不是语音条') >= 0), badSong.title)

  const badJs2 = js.replace("pvReal: false, pvAt: '', pvErr: err, pvBodyOpen: false,",
    "pvReal: true, pvAt: '', pvErr: err, pvBodyOpen: false,")
  ok('E4 失败分支变异源替换成功', badJs2 !== js)
  const badSpec = runPage(badJs2).SubscribePushPage
  API_HANDLER = async () => ({ ok: true, data: { text: '', error: '音源不可用' } })
  const t8patch = Object.assign({}, badSpec.data)
  const t8data = Object.assign({}, t8patch, { tId: 'G1' })
  const t8 = Object.assign({}, badSpec, {
    data: t8data,
    setData(p) { Object.keys(p).forEach(k => { t8data[k] = p[k] }) }
  })
  await badSpec.previewNow.call(t8)
  ok('E5 失败后仍留着真实态 ⇒ D4 判据翻红（不允许失败假绿）',
    !(t8.data.pvReal === false && t8.data.pvErr.indexOf('音源不可用') >= 0), { pvReal: t8.data.pvReal, err: t8.data.pvErr })

  console.log('\n===============================================')
  if (fail) {
    console.log('[FAIL] 失败 ' + fail + ' 条 / 共 ' + (pass + fail) + ' 条')
    fails.forEach(f => console.log('   - ' + f))
    process.exit(1)
  }
  console.log('[PASS] 全部通过：' + pass + ' 条断言')
})().catch(e => { console.error('GUARD_CRASH', e && (e.stack || e.message)); process.exit(1) })
