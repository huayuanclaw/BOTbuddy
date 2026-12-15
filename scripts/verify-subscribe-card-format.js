'use strict'
/* eslint-disable no-console */
// scripts/verify-subscribe-card-format.js
// 契约守卫：桌面端订阅推送必须发「小程序同款 Markdown 卡片」（2026-11-07）
//
// 复现的真实问题：桌面端 renderCard() 拼 `[标题](url)` 裸链接，deliver() 又用
// sendGroupMessage(id, text) 走 **msg_type=0 纯文本** ⇒ QQ 里 `**` 不渲染、链接变成
// 一长串蓝色 URL。小程序走的是 msg_type=2 Markdown：封面 + 加粗标题 + 时间/类型 +
// 「▶ 打开视频」键盘按钮，正文没有裸 URL。
//
// 守卫口径（铁律）：真跑 subCard / qqClient / deliver；不发外网、不伪造成功；
// 否定断言先剔注释；函数体提取自带长度自证；async 全 await。
const path = require('path')
const fs = require('fs')

const ROOT = path.join(__dirname, '..')
const SRC = path.join(ROOT, 'server', 'src')
const CARD_P = path.join(SRC, 'subCard.js')
const QQ_P = path.join(SRC, 'qqClient.js')
const FEEDS_P = path.join(SRC, 'feeds.js')
const SUB_P = path.join(SRC, 'actions', 'subscribe.js')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + String(extra).slice(0, 260) : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function read(p) { return fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') }
// 🚨 简单正则剔注释会误吞：字符串里的 `/*` 与后面某个 `*/` 配对，一次吃掉上万字符，
//    否定断言随之「恒绿」（查什么都没有）。这里用状态机只剥真注释，且 E0 自证剔除比例。
function stripComments(src) {
  // ① 行注释先按行删：JS 正则字面量里的引号会让「字符串状态机」卡住，
  //    只靠状态机会漏掉整行 `//` 注释 ⇒ 否定断言恒假（注释复述旧代码）。
  const noLine = src.split('\n').map(function (l) { return /^[ \t]*\/\//.test(l) ? '' : l }).join('\n')
  src = noLine
  let out = ''
  let i = 0
  let mode = 'code'
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (mode === 'code') {
      if (c === '/' && n === '/') {
        i += 2
        while (i < src.length && src[i] !== '\n') i++
        continue
      }
      if (c === '/' && n === '*') {
        i += 2
        while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++
        i = Math.min(src.length, i + 2)
        out += ' '
        continue
      }
      if (c === "'" || c === '"' || c === '`') { mode = c; out += c; i++; continue }
      out += c; i++; continue
    }
    if (c === '\\') { out += c + (n || ''); i += 2; continue }
    if (c === mode) { mode = 'code'; out += c; i++; continue }
    out += c; i++
  }
  return out
}
function balanced(src, openIdx, o, c) {
  let d = 0
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === o) d++
    else if (src[i] === c) { d--; if (d === 0) return src.slice(openIdx, i + 1) }
  }
  return src.slice(openIdx)
}
function extractFn(src, name) {
  const m = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(').exec(src)
  if (!m) return ''
  const parenOpen = src.indexOf('(', m.index)
  const parenClose = balanced(src, parenOpen, '(', ')')
  const afterParen = parenOpen + parenClose.length
  const braceOpen = src.indexOf('{', afterParen)
  if (braceOpen < 0) return ''
  return balanced(src, braceOpen, '{', '}')
}

const card = require(CARD_P)
const COVER = 'https://i0.hdslb.com/bfs/archive/cover.jpg'
const COVER_MD = '![封面 #480px #300px](' + COVER + ')'
const URL_BV = 'https://www.bilibili.com/video/BV1TEST'
const NOW = Date.now()
const item = function (patch) {
  return Object.assign({
    id: 'BV_NEW', title: '今日立冬，寒意渐深', url: URL_BV,
    cover: COVER, ts: NOW - 5 * 60 * 1000, kind: '视频',
  }, patch || {})
}

async function main() {
  /* ══ A. 卡片契约：与小程序 _subCard 逐字对齐 ══ */
  section('A. 卡片契约（真跑 subCard 纯函数）')
  ok('A0 提取自证：拿到真实模块与关键函数',
    typeof card.buildCard === 'function' && typeof card.cardOne === 'function' &&
    typeof card.cardMulti === 'function' && typeof card.openKeyboard === 'function' &&
    card.MAX_ITEMS === 8)

  const bb = card.brand('bilibili'), bm = card.brand('wechatMp'), bw = card.brand('weibo')
  ok('A1 三源品牌图标/缺省名不漂移',
    bb.icon === '📺 ' && bb.defName === 'B站UP主' && bb.openOne === '▶ 打开视频' &&
    bm.icon === '📢 ' && bm.defName === '公众号' && bm.openOne === '▶ 查看全文' &&
    bw.icon === '🧣 ' && bw.defName === '微博博主' && bw.openOne === '▶ 查看微博')
  ok('A2 动词按 kind / 源类型分型（截图里的「更新了新视频」）',
    card.kindVerb('视频', true) === '更新了新视频' && card.kindVerb('视频', false) === '发了新视频' &&
    card.kindVerb('专栏', true) === '发布了新专栏' && card.kindVerb('文章', true) === '发布了新文章' &&
    card.kindVerb('动态', true) === '发布了新动态' && card.kindVerb('微博', true) === '发了新微博' &&
    card.kindVerb('新闻', true) === '更新了')
  ok('A3 mdSafe 抹掉会破坏卡片的 markdown 元字符',
    !/[*_`\[\]()]/.test(card.mdSafe('标题 `code` [链接](url) _斜_ **粗**')))
  const fixed = new Date(2026, 10, 7, 7, 5).getTime()
  ok('A4 时间文案是 MM-DD HH:mm（与截图 11-07 07:00 同款）',
    /^\d{2}-\d{2} \d{2}:\d{2}$/.test(card.timeText(fixed)) && card.timeText(fixed) === '11-07 07:05')
  ok('A5 封面片段带显式尺寸且 http 强制升 https',
    card.imgMd(COVER, '封面', 480, 300) === COVER_MD &&
    card.imgMd('http://x/y.jpg', '封面', 480, 300).indexOf('](https://x/y.jpg)') > 0)
  ok('A6 imgMdOk 只收合规片段（无尺寸/多行/裸 URL 一律丢弃）',
    card.imgMdOk(COVER_MD) === COVER_MD &&
    card.imgMdOk('![封面](' + COVER + ')') === '' &&
    card.imgMdOk(COVER_MD + '\n正文') === '' &&
    card.imgMdOk(COVER) === '')
  const png = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4E, 0x47]).copy(png, 0)
  png.writeUInt32BE(640, 16); png.writeUInt32BE(360, 20)
  const dim = card.imgSizeOf(png)
  ok('A7 图片头真解析宽高（不是写死默认尺寸）', !!dim && dim[0] === 640 && dim[1] === 360, JSON.stringify(dim))

  const kb = card.openKeyboard('▶ 打开视频', URL_BV)
  const btn = kb && kb.content.rows[0].buttons[0]
  ok('A8 键盘是官方 action.type=0 跳转按钮，标签/权限/提示齐备',
    !!btn && btn.id === 'sub_open' && btn.render_data.label === '▶ 打开视频' &&
    btn.render_data.style === 1 && btn.action.type === 0 && btn.action.permission.type === 2 &&
    btn.action.data === URL_BV && !!btn.action.unsupport_tips)
  ok('A9 无有效 URL 绝不挂死按钮', card.openKeyboard('▶ 打开视频', '') === null &&
    card.openKeyboard('▶ 打开视频', 'javascript:alert(1)') === null)

  const c1 = card.cardOne('bilibili', '人民网', item(), COVER_MD)
  ok('A10 单条卡片头部＝「**📺 {name} 更新了新视频**」',
    c1.markdown.indexOf('**📺 人民网 更新了新视频**') === 0, c1.markdown.slice(0, 80))
  ok('A11 封面在头部之后、正文之前，且带显式尺寸',
    c1.markdown.indexOf(COVER_MD) > c1.markdown.indexOf('**') && /#\d+px\s#\d+px/.test(c1.markdown))
  ok('A12 正文＝加粗标题 + 🕒 时间 · 类型 + 🔥刚刚更新',
    c1.markdown.indexOf('**今日立冬，寒意渐深**') > 0 &&
    /🕒 \d{2}-\d{2} \d{2}:\d{2} · 视频  🔥刚刚更新/.test(c1.markdown))
  ok('A13 🚨 正文绝不出现裸 URL（链接只走键盘按钮）',
    c1.markdown.indexOf(URL_BV) < 0 && c1.markdown.indexOf('https://www.bilibili') < 0, c1.markdown)
  ok('A14 三级降级内容齐备：带图 / 无图 / 纯文本',
    !!c1.markdown && c1.fallbackMarkdown.indexOf('![') < 0 &&
    c1.fallbackMarkdown.indexOf('**📺 人民网') === 0 && c1.plain.indexOf(URL_BV) > 0)
  ok('A15 新鲜度钩子只在 30 分钟内出现',
    !/🔥/.test(card.cardOne('bilibili', 'n', item({ ts: NOW - 40 * 60 * 1000 }), COVER_MD).markdown))
  const bad = card.cardOne('bilibili', 'a*b', item({ title: '标题 `code` [链接](url)' }), COVER_MD)
  ok('A16 标题/名称元字符进了卡片已被抹掉（否则整条发送失败）',
    bad.markdown.indexOf('`code`') < 0 && bad.markdown.indexOf('[链接]') < 0 && bad.markdown.indexOf('a*b') < 0)
  ok('A17 无封面不产出残缺 markdown', card.cardOne('bilibili', 'n', item(), '').markdown.indexOf('![') < 0)

  const many = []
  for (let i = 0; i < 10; i++) many.push(item({ id: 'BV_' + i, title: '第 ' + i + ' 条' }))
  const cm = card.cardMulti('bilibili', '天狼月季', many, COVER_MD)
  ok('A18 多更卡片「一口气更新了 N 条」+ 8 条上限 + 余数说明',
    cm.markdown.indexOf('**📺 天狼月季 一口气更新了 10 条**') > 0 &&
    cm.markdown.indexOf('… 还有 2 条') > 0 && cm.markdown.indexOf('10. 第 9 条') < 0 && cm.shown === 8)
  ok('A19 多更按钮是「▶ 查看最新视频」，且正文依然无裸 URL',
    cm.keyboard.content.rows[0].buttons[0].render_data.label === '▶ 查看最新视频' &&
    cm.markdown.indexOf(URL_BV) < 0)
  const mp = card.cardOne('wechatMp', '祝桥生活圈', item({ kind: '文章' }), '')
  ok('A20 公众号品牌/按钮不串成 B站',
    mp.markdown.indexOf('**📢 祝桥生活圈 发布了新文章**') === 0 &&
    mp.keyboard.content.rows[0].buttons[0].render_data.label === '▶ 查看全文')

  /* ══ B. buildCard 统一出口（不联网） ══ */
  section('B. buildCard 统一出口')
  const b1 = await card.buildCard('bilibili', '人民网', [item()], { coverMd: COVER_MD })
  ok('B1 注入已解析封面 → 单条卡片带图、带按钮', b1.hasCover === true && !!b1.keyboard && b1.shown === 1)
  const b2 = await card.buildCard('bilibili', '人民网', [item()], { probe: false })
  ok('B2 probe:false 不联网也出带尺寸封面（缺省尺寸回退）',
    b2.hasCover === true && /#\d+px\s#\d+px/.test(b2.markdown))
  const b3 = await card.buildCard('bilibili', '人民网', [item()], { coverMd: '![封面](' + COVER + ')' })
  ok('B3 非法封面片段被拦下，绝不产出无尺寸图片', b3.hasCover === false && b3.markdown.indexOf('![') < 0)
  const b4 = await card.buildCard('bilibili', '人民网', [], { probe: false })
  ok('B4 空条目不抛异常，给出「（无标题）」单条卡片',
    b4.shown === 1 && b4.markdown.indexOf('（无标题）') > 0)
  const b5 = await card.buildCard('bilibili', '人民网', many, { coverMd: COVER_MD })
  ok('B5 多条自动走 cardMulti（不是逐条罗列裸链接）',
    b5.markdown.indexOf('一口气更新了 10 条') > 0 && b5.markdown.indexOf(URL_BV) < 0)

  /* ══ C. qqClient 结构化组包（假 fetch 真跑） ══ */
  section('C. qqClient 结构化组包')
  const qq = require(QQ_P)
  const captured = []
  const realFetch = global.fetch
  global.fetch = async function (url, init) {
    if (String(url).indexOf('getAppAccessToken') >= 0) {
      return { status: 200, json: async function () { return { access_token: 'tk_test', expires_in: 7200 } } }
    }
    captured.push({ url: String(url), body: JSON.parse((init && init.body) || '{}') })
    return { status: 200, json: async function () { return { id: 'msg_real' } } }
  }
  try {
    await qq.withBotCredential({ appId: 'app_card_test', secret: 'sec_card_test' }, async function () {
      await qq.sendGroupMessage('GRP_A', { markdown: c1.markdown, keyboard: c1.keyboard })
      await qq.sendGroupMessage('GRP_A', '旧版纯文本')
      await qq.sendChannelMessage('CHAN_A', { markdown: c1.markdown, keyboard: c1.keyboard })
      await qq.sendChannelMessage('CHAN_A', '旧版频道纯文本')
      await qq.sendGroupMessage('GRP_A', { markdown: { content: '对象形态' } })
    })
  } finally {
    global.fetch = realFetch
  }
  const bodies = captured.map(function (x) { return x.body })
  ok('C0 提取自证：真的发出了 5 个请求', captured.length === 5, JSON.stringify(captured.map(function (x) { return x.url })))
  ok('C1 🚨 群卡片 msg_type=2 + content 必须为空 + markdown 原样 + keyboard 透传',
    bodies[0].msg_type === 2 && bodies[0].content === '' &&
    bodies[0].markdown.content === c1.markdown && !!bodies[0].keyboard &&
    bodies[0].keyboard.content.rows[0].buttons[0].action.data === URL_BV)
  ok('C2 群 markdown 正文不含裸 URL（与卡片一致）', bodies[0].markdown.content.indexOf(URL_BV) < 0)
  ok('C3 旧字符串调用仍是 msg_type=0 纯文本（不回归）',
    bodies[1].msg_type === 0 && bodies[1].content === '旧版纯文本' && !bodies[1].markdown)
  // 🚨 2026-11-16 修正：频道官方通用参数里**没有 keyboard**，实测透传会 304057
  //    「not allowed custom keyborad」。旧断言把错误当契约，正是它让频道发送一直失败。
  ok('C4 频道结构化按官方 payload：不带 msg_type、不带 keyboard',
    bodies[2].msg_type === undefined && bodies[2].content === '' &&
    bodies[2].markdown.content === c1.markdown && bodies[2].keyboard === undefined)
  // 频道接口官方字段集**没有 msg_type**（那是群/单聊的字段）——与 C4 同口径。
  // 旧版字符串调用同样不得带 msg_type，否则与 C4 自相矛盾（2026-11-16 修正）。
  ok('C5 频道旧字符串调用不回归（仍发纯文本 content，且不带 msg_type）',
    bodies[3].msg_type === undefined && bodies[3].content === '旧版频道纯文本')
  ok('C6 markdown 既收字符串也收官方 {content} 对象',
    bodies[4].msg_type === 2 && bodies[4].markdown.content === '对象形态')
  const qqSrc = stripComments(read(QQ_P))
  const sendGroupFn = extractFn(qqSrc, 'sendGroupMessage')
  ok('C7 源码自证：sendGroupMessage 函数体真的有 markdown 分支（长度 > 600）',
    sendGroupFn.length > 600 && /msg_type: 2/.test(sendGroupFn) && /content: ''/.test(sendGroupFn),
    'len=' + sendGroupFn.length)

  /* ══ D. deliver 端到端（假库 + 假 QQ + 假抓取源，真跑 subscribe.js） ══ */
  section('D. deliver 端到端：结构化发送 + 三级降级')
  function match(doc, q) {
    for (const k in (q || {})) {
      const c = q[k], v = doc[k]
      if (c && typeof c === 'object' && !Array.isArray(c)) {
        for (const op in c) {
          if (op === '$ne') { if (v === c[op]) return false }
          else if (op === '$in') { if ((c[op] || []).indexOf(v) < 0) return false }
          else if (op === '$gte') { if (!(v >= c[op])) return false }
          else return false
        }
      } else if (v !== c) return false
    }
    return true
  }
  class FakeColl {
    constructor(docs) { this.docs = (docs || []).map(function (d) { return Object.assign({}, d) }) }
    find(q) {
      const rows = this.docs.filter(function (d) { return match(d, q) })
      return { toArray: async function () { return rows.map(function (d) { return Object.assign({}, d) }) } }
    }
    async findOne(q) { const rows = await this.find(q).toArray(); return rows[0] || null }
    async updateOne(q, upd) {
      const doc = this.docs.filter(function (d) { return match(d, q) })[0]
      if (!doc) return { matched: 0 }
      if (upd && upd.$set) Object.assign(doc, upd.$set)
      if (upd && upd.$inc) for (const k in upd.$inc) doc[k] = (Number(doc[k]) || 0) + upd.$inc[k]
      return { matched: 1 }
    }
    async insertOne(d) { this.docs.push(Object.assign({}, d)); return { inserted: 1 } }
  }
  const state = { sends: [], results: null, binds: [], cur: { appId: '', secret: '', source: 'none' } }
  function nextResult() {
    const list = Array.isArray(state.results) ? state.results : [state.results]
    const r = list[Math.min(state.sends.length - 1, list.length - 1)]
    if (r && r.__throw) throw new Error(r.__throw)
    return r || { ok: true, configured: true, data: { message_id: 'msg_real' } }
  }
  const fakeQq = {
    withBotCredential(cred, fn) { state.binds.push(Object.assign({}, cred)); return fn() },
    currentCred() { return Object.assign({}, state.cur) },
    async sendGroupMessage(id, opts) {
      state.sends.push({ channel: 'group', id: id, opts: opts, cred: state.binds[state.binds.length - 1] || null })
      return nextResult()
    },
    async sendChannelMessage(id, opts) {
      state.sends.push({ channel: 'channel', id: id, opts: opts, cred: state.binds[state.binds.length - 1] || null })
      return nextResult()
    },
  }
  const fakeFeeds = {
    isHttpUrl: function (s) { return /^https?:\/\//i.test(String(s || '')) },
    stripTags: function (s) { return String(s || '') },
    absUrl: function (s) { return String(s || '') },
    httpsify: function (s) { return String(s || '') },
    httpGet: async function () { return { status: 200, body: '{}' } },
    biliUserInfo: async function () { return { name: 'UP主' } },
    biliFeedItems: async function () { return { items: [item()], diag: [], source: 'bilibili' } },
    weiboFeedItems: async function () { return { items: [], diag: [], source: '', reason: '微博需聚合源' } },
    wechatMpFeedItems: async function () { return { items: [], diag: [], source: '', reason: '未配置' } },
    rssFeedItems: async function () { return { items: [], diag: [], source: '', reason: '无条目' } },
  }
  // 注入包装：buildCard 仍是真函数，只把封面探测固定下来，守卫绝不碰外网
  const wrappedCard = Object.assign({}, card, {
    buildCard: function (type, name, items) { return card.buildCard(type, name, items, { coverMd: COVER_MD }) },
  })
  function inject(p, obj) {
    delete require.cache[p]
    require.cache[p] = { id: p, filename: p, loaded: true, exports: obj, children: [], paths: [] }
  }
  inject(CARD_P, wrappedCard)
  inject(QQ_P, fakeQq)
  inject(FEEDS_P, fakeFeeds)
  const sub = require(SUB_P)

  function mkRec(patch) {
    return Object.assign({
      _id: 'sub_a', botAppId: 'app_real', type: 'bilibili', uid: '123', name: '人民网',
      pushTargetType: 'group', pushTargetId: 'GRP_A', pushTargetLabel: '测试群',
      enabled: true, digest: false, checkIntervalMin: 5,
      lastCheckedAt: new Date(NOW - 3600 * 1000), lastPushedItemId: 'BV_OLD',
      pendingItems: [], pushLog: [], pushCount: 0, pushFailCount: 0, pushItemCount: 0,
    }, patch || {})
  }
  const BOTS = [{ _id: 'b_a', appId: 'app_real', botAppId: 'app_real', appSecret: 'sec_real', isActive: true }]
  function makeDb(subs, bots) {
    const map = {
      subscribe_sources: new FakeColl(subs), user_bots: new FakeColl(bots),
      bot_config: new FakeColl([]), scheduler_runs: new FakeColl([]),
    }
    return function coll(n) { return map[n] || (map[n] = new FakeColl([])) }
  }
  function reset() { state.sends = []; state.results = null; state.binds = []; state.cur = { appId: '', secret: '', source: 'none' } }

  reset()
  let coll = makeDb([mkRec()], BOTS)
  let out = await sub.scanFeeds(coll, { now: NOW, dryRun: false })
  let back = await coll('subscribe_sources').findOne({ _id: 'sub_a' })
  ok('D0 提取自证：scanFeeds 真的跑完并推进了游标', out.pushed === 1 && back.lastPushedItemId === 'BV_NEW', JSON.stringify(out.details))
  ok('D1 🚨 发出去的是结构化 Markdown 卡片（不是纯文本字符串）',
    state.sends.length === 1 && !!state.sends[0].opts && typeof state.sends[0].opts === 'object' &&
    typeof state.sends[0].opts.markdown === 'string' && !!state.sends[0].opts.keyboard,
    JSON.stringify(state.sends[0] && state.sends[0].opts).slice(0, 220))
  ok('D2 卡片内容＝小程序同款（头部/封面/时间/按钮），正文无裸 URL',
    state.sends[0].opts.markdown.indexOf('**📺 人民网 更新了新视频**') === 0 &&
    state.sends[0].opts.markdown.indexOf(COVER_MD) > 0 &&
    state.sends[0].opts.markdown.indexOf(URL_BV) < 0 &&
    state.sends[0].opts.keyboard.content.rows[0].buttons[0].action.data === URL_BV)
  ok('D3 推送成功后 pushCount=1、错误清空', back.pushCount === 1 && back.lastPushError === '')

  reset()
  state.results = [
    { ok: false, configured: true, error: '封面图被平台拒绝' },
    { ok: true, configured: true, data: { message_id: 'm2' } },
  ]
  coll = makeDb([mkRec()], BOTS)
  out = await sub.scanFeeds(coll, { now: NOW, dryRun: false })
  ok('D4 带图失败 ⇒ 退无图卡片成功，note 如实写「无图卡片」',
    out.pushed === 1 && state.sends.length === 2 &&
    state.sends[1].opts.markdown.indexOf('![') < 0 && !!state.sends[1].opts.keyboard &&
    /无图卡片/.test(String((await coll('subscribe_sources').findOne({ _id: 'sub_a' })).lastPushNote || '')),
    JSON.stringify(state.sends.map(function (x) { return x.opts && Object.keys(x.opts) })))

  reset()
  state.results = [
    { ok: false, configured: true, error: 'markdown 被拒' },
    { ok: false, configured: true, error: 'markdown 仍被拒' },
    { ok: true, configured: true, data: { message_id: 'm3' } },
  ]
  coll = makeDb([mkRec()], BOTS)
  out = await sub.scanFeeds(coll, { now: NOW, dryRun: false })
  ok('D5 两级卡片都失败 ⇒ 纯文本兜底，且兜底内容不含裸 markdown 语法',
    out.pushed === 1 && state.sends.length === 3 &&
    typeof state.sends[2].opts.content === 'string' && !state.sends[2].opts.markdown &&
    state.sends[2].opts.content.indexOf('**') < 0 && state.sends[2].opts.content.indexOf('![') < 0 &&
    /纯文本兜底/.test(String((await coll('subscribe_sources').findOne({ _id: 'sub_a' })).lastPushNote || '')))

  reset()
  state.results = { ok: true, configured: false, data: { message_id: 'mock_msg' } }
  coll = makeDb([mkRec()], BOTS)
  out = await sub.scanFeeds(coll, { now: NOW, dryRun: false })
  ok('D6 🚨 MOCK 不降级、不假绿（只发一次且判失败）',
    out.pushed === 0 && state.sends.length === 1 &&
    /MOCK/.test(String((await coll('subscribe_sources').findOne({ _id: 'sub_a' })).lastPushError || '')))

  reset()
  state.results = { __throw: 'sub push card timeout 4000ms' }
  coll = makeDb([mkRec()], BOTS)
  out = await sub.scanFeeds(coll, { now: NOW, dryRun: false })
  ok('D7 超时不降级重发（一次调用不能刷 2~3 条），如实标「未确认」',
    out.pushed === 1 && state.sends.length === 1 &&
    /未重复发送/.test(String((await coll('subscribe_sources').findOne({ _id: 'sub_a' })).lastPushNote || '')))

  reset()
  coll = makeDb([mkRec({ pushTargetType: 'channel', pushTargetId: 'CHAN_A' })], BOTS)
  out = await sub.scanFeeds(coll, { now: NOW, dryRun: false })
  ok('D8 频道目标也走同一张结构化卡片（不是裸文本）',
    out.pushed === 1 && state.sends.length === 1 && state.sends[0].channel === 'channel' &&
    typeof state.sends[0].opts.markdown === 'string', JSON.stringify(state.sends[0] && state.sends[0].opts).slice(0, 160))

  /* ══ E. 源码契约（剔注释 + 提取自证） ══ */
  section('E. 源码契约')
  const subRaw = read(SUB_P)
  const subSrc = stripComments(subRaw)
  const renderFn = extractFn(subSrc, 'renderCard')
  const deliverFn = extractFn(subSrc, 'deliver')
  ok('E0 提取自证：剔注释后仍保留 ≥60% 源码、无行注释残留，且 renderCard / deliver 函数体非空',
    subSrc.length >= subRaw.length * 0.6 && !/^[ \t]*\/\//m.test(subSrc) &&
    renderFn.length > 30 && /return/.test(renderFn) && deliverFn.length > 1000,
    'kept=' + Math.round(subSrc.length / subRaw.length * 100) + '% len=' + renderFn.length + '/' + deliverFn.length)
  ok('E1 renderCard 只有唯一出口 subCard.buildCard（预览与实发同一排版）',
    /subCard\.buildCard\(/.test(renderFn) && !/\['\s*\+\s*t/.test(renderFn), renderFn.slice(0, 200))
  ok('E2 🚨 旧裸链接拼接 `[标题](url)` 已从卡片渲染里消失',
    !/\]\(' \+ u \+ '\)'/.test(renderFn) && !/\['\s*\+\s*t\s*\+\s*'\]\('/.test(renderFn))
  ok('E3 两处调用点都 await renderCard（async 不漏等）',
    (subSrc.match(/await renderCard\(/g) || []).length === 2)
  ok('E4 deliver 先发 markdown+keyboard，再退无图，再退纯文本',
    /markdown: md, keyboard: keyboard/.test(deliverFn) && /markdown: noImgMd/.test(deliverFn) &&
    /content: plain/.test(deliverFn) && /tries\.push/.test(deliverFn))
  ok('E5 deliver 不再把 card.markdown 当纯文本直接外发',
    !/sendGroupMessage\(tg\.id, card\.markdown\)/.test(deliverFn))
  ok('E6 四条投递路径仍全部拿到 coll（凭据绑定不回归）',
    (subSrc.match(/await deliver\((?:user|null), rec, card, coll\)/g) || []).length === 4)

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail) process.exitCode = 1
}

main().catch(function (e) {
  console.error('守卫自身异常：', e && e.stack)
  process.exitCode = 1
})
