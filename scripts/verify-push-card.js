'use strict'
/**
 * 守卫：定时内容推送在 QQ 里显示为 Markdown 图文卡片（2026-11-07）
 * ─────────────────────────────────────────────────────────────
 * 用户诉求：「能推送成功，显示模式改成图3那种卡片」——旧版把整段正文
 *   以 msg_type=0 纯文本发出，QQ 里 ** 不渲染、链接被染成一整条蓝色长链。
 *
 * 本守卫真跑（不是正则猜）：
 *   A 源码契约：卡片构造器 / 统一挂载 / 三级降级 / MOCK 与超时短路 / 单聊协议
 *   B subCard.cardGeneric：封面尺寸、键盘结构、无封面、无链接、危险字符、协议不篡改
 *   C task/build：各内容源的 card 摘要是真值，失败不回传
 *   D executeTask：卡片成功 / 去封面 / 纯文本兜底 / MOCK / 超时 / 单聊 / 子频道
 *   E 变异测试：去掉卡片、删 MOCK 短路、删超时保护、c2c 退回文本 ⇒ 判据必须翻红
 *
 * 运行：node scripts/verify-push-card.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const Module = require('module')

const ROOT = path.resolve(__dirname, '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const tasksRaw = R('server/src/actions/tasks.js')
const subRaw = R('server/src/subCard.js')
const pageRaw = R('desktop/src/pages/subscribe/SubscribePush.page.tsx')
const cssRaw = R('desktop/src/pages/subscribe/push.css')
const P = {
  tasks: path.join(ROOT, 'server', 'src', 'actions', 'tasks.js'),
  sub: path.join(ROOT, 'server', 'src', 'subCard.js'),
  qq: path.join(ROOT, 'server', 'src', 'qqClient.js'),
  daily: path.join(ROOT, 'server', 'src', 'daily.js'),
  feeds: path.join(ROOT, 'server', 'src', 'feeds.js'),
  media: path.join(ROOT, 'server', 'src', 'actions', 'media.js'),
  botCred: path.join(ROOT, 'server', 'src', 'botCredential.js'),
}

let pass = 0, fail = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 300))) }
}

// 状态机剔注释：否定断言必须先看剔后代码，且自证没有把整页剔没
function stripComments(s) {
  let out = '', i = 0, mode = 'code', quote = ''
  while (i < s.length) {
    const c = s[i], n = s[i + 1]
    if (mode === 'code') {
      if (c === '/' && n === '/') { mode = 'line'; i += 2; continue }
      if (c === '/' && n === '*') { mode = 'block'; i += 2; continue }
      if (c === "'" || c === '"' || c === '`') { quote = c; mode = 'str'; out += c; i++; continue }
      out += c; i++; continue
    }
    if (mode === 'line') { if (c === '\n') { mode = 'code'; out += '\n' } i++; continue }
    if (mode === 'block') { if (c === '*' && n === '/') { mode = 'code'; i += 2; continue } i++; continue }
    if (c === quote && s[i - 1] !== '\\') mode = 'code'
    out += c; i++
  }
  return out
}

// ════════════════════ A. 源码契约 ════════════════════
console.log('\n=== A. 源码契约（先断言提取数 > 0）===')
ok('A1 四个源码都读到且非空',
  tasksRaw.length > 20000 && subRaw.length > 9000 && pageRaw.length > 12000 && cssRaw.length > 8000,
  { tasks: tasksRaw.length, sub: subRaw.length, page: pageRaw.length, css: cssRaw.length })
const tasksClean = stripComments(tasksRaw)
ok('A2 剔注释自证：状态机保留了足够多的真实代码',
  tasksClean.length > tasksRaw.length * 0.6 && tasksClean.length < tasksRaw.length,
  { raw: tasksRaw.length, clean: tasksClean.length })
ok('A3 subCard 导出通用图文卡 cardGeneric，且备齐单聊/降级/键盘三份内容',
  /function cardGeneric\(/.test(subRaw) && /cardOne, cardMulti, cardGeneric, buildCard/.test(subRaw) &&
  /c2cMarkdown:/.test(subRaw) && /c2cFallbackMarkdown:/.test(subRaw) && /fallbackMarkdown:/.test(subRaw))
ok('A4 构建器一处收口挂卡片，task/build 回传 card 摘要给预览',
  // 第三参 ctx 只带 botAppId/ownerUserId（按机器人读服务密钥），挂卡片仍是一处收口。
  /return attachCard\(await buildTaskContentRaw\(coll, source, ctx\)\)/.test(tasksClean) &&
  /card: built\.ok && built\.card \? \(built\.card\.summary \|\| null\) : null/.test(tasksClean))
ok('A5 执行器卡片优先三级降级，单聊显式传 markdown / text',
  /mode: 'card'/.test(tasksClean) && /mode: 'no-cover'/.test(tasksClean) && /mode: 'text'/.test(tasksClean) &&
  /tr\.mode === 'text' \? 'text' : 'markdown'/.test(tasksClean))
ok('A6 MOCK 当场停、超时不降级重发、ok3 兼容单聊 messageId',
  /one\.configured === false/.test(tasksClean) &&
  /请求超时未确认，未降级重发/.test(tasksRaw) &&
  /d\.message_id \|\| d\.messageId/.test(tasksClean))
ok('A7 剔注释后不再有「把 content 当纯文本直发」的旧调用',
  !/sendGroupMessage\(t\.id, content, 0\)/.test(tasksClean) &&
  !/sendC2cMessage\(t\.id, content, 0\)/.test(tasksClean))
ok('A8 前端照摘要画 QQ 实际卡片，CSS 用纸语变量且无硬编码色值',
  pageRaw.indexOf('QQ 里实际显示 · Markdown 图文卡片') >= 0 &&
  (pageRaw.match(/psh-pv-qq-/g) || []).length >= 6 &&
  (cssRaw.match(/\.psh-pv-qq-/g) || []).length >= 8 &&
  !/#([0-9a-fA-F]{3,8})\b/.test(cssRaw) && !/rgba?\(/.test(cssRaw))

// ════════════════════ B. 卡片构造器真跑 ════════════════════
console.log('\n=== B. subCard.cardGeneric 真跑 ===')
const subCard = require(P.sub)
const COVER_MD = subCard.imgMd('https://i1.hdslb.com/cover.jpg', '封面', 480, 300)
const base = { head: '网上搜索 · 视频「猫和老鼠」', title: '猫和老鼠 | 交给泰菲你就放心吧！', meta: '推送 11-01 20:02 · 视频', url: 'https://www.bilibili.com/video/BV1q4486nEd7', buttonLabel: '▶ 打开视频' }
const withCover = subCard.cardGeneric(Object.assign({}, base, { coverMd: COVER_MD }))
ok('B1 带封面：markdown 依次为头行 / 带显式尺寸封面 / 粗体正文 / 时间行，正文无裸 URL',
  withCover.markdown.indexOf('![封面 #480px #300px](https://i1.hdslb.com/cover.jpg)') >= 0 &&
  withCover.markdown.indexOf('**猫和老鼠 | 交给泰菲你就放心吧！**') >= 0 &&
  withCover.markdown.indexOf('🕒 推送') >= 0 &&
  !/https?:\/\/[^\s)]+/.test(withCover.markdown.split('\n').filter(l => l.indexOf('![封面') < 0).join('\n')),
  withCover.markdown)
ok('B2 键盘是官方结构，按钮 data 就是真实链接，正文不重复贴 URL',
  withCover.keyboard && withCover.keyboard.content.rows[0].buttons[0].action.data === base.url &&
  withCover.keyboard.content.rows[0].buttons[0].render_data.label === '▶ 打开视频' &&
  withCover.markdown.indexOf(base.url) < 0)
ok('B3 无封面：fallbackMarkdown 为空，主 markdown 不含图片片段',
  (() => {
    const c = subCard.cardGeneric(base)
    return c.hasCover === false && c.fallbackMarkdown === '' && c.markdown.indexOf('![封面') < 0
  })())
ok('B4 没有有效链接就不挂死按钮，单聊正文也不出现空链接',
  (() => {
    const c = subCard.cardGeneric(Object.assign({}, base, { url: '' }))
    return c.keyboard === null && c.buttonLabel === '' && c.c2cMarkdown.indexOf('](') < 0
  })())
ok('B5 markdown 特殊字符被清洗，不会把卡片语法撑坏',
  (() => {
    const c = subCard.cardGeneric(Object.assign({}, base, { head: '**标题[带](括号)**', title: 'a*b_c`d' }))
    return c.markdown.indexOf('**标题[带](括号)**') < 0 && c.title.indexOf('*') < 0 && c.title.indexOf('`') < 0
  })())
ok('B6 纯文本兜底仍带真实链接；http 链接保持原样（不擅自改协议）',
  (() => {
    const c = subCard.cardGeneric(Object.assign({}, base, { url: 'http://cdn.example.com/a' }))
    return c.plain.indexOf('http://cdn.example.com/a') >= 0 &&
      c.keyboard.content.rows[0].buttons[0].action.data === 'http://cdn.example.com/a'
  })())
ok('B7 单聊版把链接写成 markdown 超链接（c2c 接口不支持 keyboard）',
  withCover.c2cMarkdown.indexOf('[▶ 打开视频](https://www.bilibili.com/video/BV1q4486nEd7)') >= 0 &&
  withCover.c2cFallbackMarkdown.indexOf('![封面') < 0)

// ════════════════════ 假依赖 ════════════════════
const Q = { sends: [], handler: null, reset() { this.sends = []; this.handler = null } }
const OK_RESULT = call => ({ ok: true, configured: true, data: { message_id: 'MSG-' + Q.sends.length } })
const fakeQQ = {
  currentCred: () => ({ appId: 'APP1', secret: 'SEC1' }),
  getMusicUrl: async () => ({ ok: false }),
  async sendGroupMessage(id, body) { return this._rec('group', id, body) },
  async sendC2cMessage(id, body, msgType) { return this._rec('c2c', id, body, msgType) },
  async sendChannelMessage(id, body) { return this._rec('channel', id, body) },
  _rec(kind, id, body, msgType) {
    const call = { kind, id, body, msgType }
    Q.sends.push(call)
    return Q.handler ? Q.handler(call, Q.sends.length) : OK_RESULT(call)
  },
}
const p2 = n => String(n).padStart(2, '0')
const fakeDaily = {
  bjNow: () => new Date(Date.now() + 8 * 3600 * 1000),
  bjDateStr: d => d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate()),
  lunarStr: () => '十月初一',
  newsOf: async () => ({ ok: true, items: ['要闻甲', '要闻乙'] }),
  buildDaily: async () => ({ text: '早安正文', modules: [], sections: [] }),
}
const fakeFeeds = { rssFeedItems: async () => ({ items: [], reason: '' }) }
const fakeMedia = {
  searchExternal: async (type, keyword) => {
    if (type === 'video') return { mock: false, sources: ['bilibili'], list: [{ title: '猫和老鼠', url: 'https://www.bilibili.com/video/BV1xx', cover: 'https://i1.hdslb.com/cover.jpg', durationText: '3:26', author: 'UP主' }] }
    if (type === 'image') return { mock: false, sources: ['360'], list: [{ title: '猫咪图', url: 'https://img.so.com/a.jpg', thumb: 'http://img.so.com/t1.jpg' }] }
    if (type === 'audio') return { mock: false, sources: ['netease'], list: [{ title: '花好月圆', artist: '民乐团', url: 'https://music.163.com/song.mp3', duration: 214 }] }
    return { mock: true, sources: [], list: [] }
  },
}
let MEDIA_MOCK = false
const fakeBotCred = {
  resolve: async () => MEDIA_MOCK ? { ok: false, err: '没有凭据' } : ({ ok: true, bound: true, cred: { appId: 'APP1', secret: 'SEC1' } }),
  run: async (gate, fn) => gate.ok ? ({ ok: true, value: await fn() }) : ({ ok: false, err: gate.err }),
}
function inject(p, obj) {
  const m = new Module(p, module)
  m.filename = p; m.loaded = true; m.exports = obj
  require.cache[p] = m
}
function fresh(p) { try { delete require.cache[require.resolve(p)] } catch (_) {} }
function compile(src) {
  const m = new Module(P.tasks, module)
  m.filename = P.tasks
  m.paths = Module._nodeModulePaths(path.dirname(P.tasks))
  m._compile(src, P.tasks)
  return m.exports
}
function installFakes() {
  for (const k of Object.keys(P)) fresh(P[k])
  inject(P.qq, fakeQQ); inject(P.daily, fakeDaily); inject(P.feeds, fakeFeeds)
  inject(P.media, fakeMedia); inject(P.botCred, fakeBotCred)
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
const ROW = {
  id: 'task_1', ownerUserId: 'u1', botAppId: 'APP1', name: '视频推送',
  source: { type: 'webSearch', keyword: '猫和老鼠', mediaType: 'video', count: 1 },
  content: '', targetGroups: ['G1'], targetC2C: [], targetChannels: [],
  runCount: 0, successCount: 0, failCount: 0, channelLabels: {},
}
async function runBuild(mod, source) {
  const hs = new Map()
  mod.regAll((name, fn) => hs.set(name, fn))
  return await hs.get('task/build')({ user: USER, payload: { source, groupIds: ['G1'], channelIds: [] }, coll: makeDb().coll })
}
async function runExecute(src, row, handler) {
  Q.reset(); Q.handler = handler || null
  installFakes()
  const mod = (src === tasksRaw) ? (fresh(P.tasks), require(P.tasks)) : compile(src)
  const db = makeDb()
  const out = await mod.executeTask(db.coll, JSON.parse(JSON.stringify(row)), { trigger: 'manual' })
  return { out, sends: Q.sends.slice(), logs: db.logs }
}

// ════════════════════ C. task/build 的 card 摘要是真值 ════════════════════
console.log('\n=== C. task/build 真跑：卡片摘要与预览同源 ===')
let M
;(async () => {
  installFakes()
  M = require(P.tasks)
  const video = await runBuild(M, ROW.source)
  const c = video.data && video.data.card
  ok('C1 视频卡片五要素全部来自真实搜索结果（不编 UP 主 / 不编封面）',
    c && c.mode === 'markdown' && c.head.indexOf('视频') >= 0 &&
    c.cover === 'https://i1.hdslb.com/cover.jpg' &&
    c.buttonLabel.indexOf('打开视频') >= 0 && c.url.indexOf('bilibili.com/video/BV1xx') >= 0 &&
    c.hasCover === true && c.meta.indexOf('· 视频') >= 0, c)
  const image = await runBuild(M, { type: 'webSearch', keyword: '猫咪', mediaType: 'image', count: 3 })
  ok('C2 图片源：多图取第一张真实图作封面，按钮随类型变',
    image.data.card.cover === 'https://img.so.com/t1.jpg' &&
    image.data.card.buttonLabel.indexOf('查看图片') >= 0)
  const text = await runBuild(M, { type: 'text', content: '今晚八点群活动' })
  ok('C3 纯文本源：无封面且不挂死按钮（没有可点链接就不出按钮）',
    text.data.card && text.data.card.hasCover === false && text.data.card.buttonLabel === '' &&
    text.data.card.url === '')
  const direct = await runBuild(M, { type: 'direct', url: 'http://cdn.example.com/a.jpg', kind: 'image', title: '我的链接' })
  ok('C4 指定媒体：封面升 https，按钮链接保持原始协议（不篡改真实地址）',
    direct.data.card.cover === 'https://cdn.example.com/a.jpg' &&
    direct.data.card.url === 'http://cdn.example.com/a.jpg', direct.data.card)
  const bad = await runBuild(M, { type: 'webSearch', keyword: '', mediaType: 'video' })
  ok('C5 构建失败不回传 card（保留示意，不拿旧内容假绿）', bad.data.card === null && bad.data.preview === null)
  const fakeMediaBak = fakeMedia.searchExternal
  fakeMedia.searchExternal = async () => ({ mock: true, sources: [], list: [{ title: '演示', url: 'https://example.invalid/a' }] })
  const mocked = await runBuild(M, { type: 'webSearch', keyword: '猫', mediaType: 'video' })
  ok('C6 外部源只给演示数据 ⇒ 卡片与预览都是 null（不把假内容排版成卡片）',
    mocked.data.card === null && mocked.data.preview === null)
  fakeMedia.searchExternal = fakeMediaBak

  // ════════════════════ D. executeTask 真跑三级降级 ════════════════════
  console.log('\n=== D. executeTask 真跑：卡片优先、失败逐层退、MOCK/超时不假绿 ===')
  const d1 = await runExecute(tasksRaw, ROW)
  ok('D1 卡片一次成功：只发 1 条，payload 是 msg_type=2 结构（markdown + keyboard + content 为空）',
    d1.out.ok === true && d1.sends.length === 1 && d1.sends[0].kind === 'group' &&
    typeof d1.sends[0].body === 'object' && d1.sends[0].body.content === '' &&
    typeof d1.sends[0].body.markdown === 'string' && d1.sends[0].body.keyboard &&
    d1.out.results[0].mode === 'card', d1.sends.map(s => typeof s.body))
  const d2 = await runExecute(tasksRaw, ROW, (call, n) => n === 1
    ? { ok: false, configured: true, error: '封面被平台拒收' } : OK_RESULT(call))
  ok('D2 带封面被拒 ⇒ 自动退成无封面卡（第二次 markdown 不含图片），共 2 次且判成功',
    d2.out.ok === true && d2.sends.length === 2 && d2.out.results[0].mode === 'no-cover' &&
    typeof d2.sends[1].body === 'object' && d2.sends[1].body.markdown.indexOf('![封面') < 0)
  const d3 = await runExecute(tasksRaw, ROW, (call, n) => n <= 2
    ? { ok: false, configured: true, error: 'markdown 被拒' } : OK_RESULT(call))
  ok('D3 卡片全被拒 ⇒ 退成原来的纯文本（字符串 payload），仍能推送成功',
    d3.out.ok === true && d3.sends.length === 3 && d3.out.results[0].mode === 'text' &&
    typeof d3.sends[2].body === 'string' && d3.sends[2].body.indexOf('bilibili.com/video/BV1xx') >= 0)
  const d4 = await runExecute(tasksRaw, ROW, () => ({ ok: true, configured: false, data: { message_id: 'MOCK' }, note: 'MOCK 模式' }))
  ok('D4 MOCK 当场停：只发 1 次、判失败、不继续降级也不记成已发送',
    d4.out.ok === false && d4.sends.length === 1 && d4.out.results[0].ok === false &&
    d4.out.results[0].configured === false)
  const d5 = await runExecute(tasksRaw, ROW, () => ({ ok: false, configured: true, error: 'request timeout' }))
  ok('D5 请求超时不降级重发（防一次触发刷屏），原因如实写明未确认',
    d5.sends.length === 1 && d5.out.ok === false &&
    d5.out.results[0].reason.indexOf('未降级重发') >= 0)
  const rowC2c = Object.assign({}, ROW, { targetGroups: [], targetC2C: ['U1'] })
  const d6 = await runExecute(tasksRaw, rowC2c)
  ok('D6 单聊走 markdown 超链接（c2c 不支持 keyboard），显式传 markdown 而非数字 0',
    d6.out.ok === true && d6.sends.length === 1 && d6.sends[0].kind === 'c2c' &&
    d6.sends[0].msgType === 'markdown' &&
    typeof d6.sends[0].body === 'string' && d6.sends[0].body.indexOf('[▶ 打开视频](') >= 0,
    d6.sends[0])
  const d6b = await runExecute(tasksRaw, rowC2c, (call, n) => n <= 2
    ? { ok: false, configured: true, error: 'markdown 拒收' } : OK_RESULT(call))
  ok('D7 单聊纯文本兜底显式传 text（不再把 content 清空）',
    d6b.out.ok === true && d6b.sends.length === 3 && d6b.sends[2].msgType === 'text' &&
    d6b.sends[2].body.indexOf('bilibili.com') >= 0)
  const d7 = await runExecute(tasksRaw, rowC2c, call => ({ ok: true, configured: true, data: { messageId: 'C2C-1' } }))
  ok('D8 单聊返回驼峰 messageId 也判成功（ok3 不再漏判 c2c）',
    d7.out.ok === true && d7.out.results[0].ok === true)
  const rowChan = Object.assign({}, ROW, { targetGroups: [], targetChannels: ['CH1'] })
  const d8 = await runExecute(tasksRaw, rowChan)
  ok('D9 子频道目标也收到结构化 markdown 卡片（不再被忽略）',
    d8.out.ok === true && d8.sends[0].kind === 'channel' &&
    typeof d8.sends[0].body === 'object' && d8.sends[0].body.markdown)

  // ════════════════════ E. 变异测试 ════════════════════
  console.log('\n=== E. 变异测试：改坏实现，判据必须翻红 ===')
  const mutate = (from, to) => {
    const bad = tasksRaw.replace(from, to)
    ok('E0 变异源真的替换成功（不是空跑）', bad !== tasksRaw && bad.length > 20000)
    return bad
  }
  {
    const bad = mutate("const card = (built.card && built.card.markdown) ? built.card : null", "const card = null")
    const r = await runExecute(bad, ROW)
    ok('E1 去掉卡片 ⇒ D1 判据翻红（又变回纯文本直发）',
      !(r.sends.length === 1 && typeof r.sends[0].body === 'object' && r.sends[0].body.markdown))
  }
  {
    const bad = mutate("if (one && one.configured === false) { r = one; break }", "if (false) { r = one; break }")
    const r = await runExecute(bad, ROW, () => ({ ok: true, configured: false, data: { message_id: 'MOCK' }, note: 'MOCK 模式' }))
    ok('E2 删掉 MOCK 短路 ⇒ D4 判据翻红（MOCK 也会连试三级）', r.sends.length > 1)
  }
  {
    const bad = mutate("if (!ok3(one) && /timeout|超时|aborted|ETIMEDOUT|ECONNRESET/i.test(emsg)) {",
      "if (false && /timeout|超时|aborted|ETIMEDOUT|ECONNRESET/i.test(emsg)) {")
    const r = await runExecute(bad, ROW, () => ({ ok: false, configured: true, error: 'request timeout' }))
    ok('E3 删掉超时保护 ⇒ D5 判据翻红（超时也会降级重发刷屏）', r.sends.length > 1)
  }
  {
    const bad = mutate("tr.mode === 'text' ? 'text' : 'markdown'", "'text'")
    const r = await runExecute(bad, rowC2c)
    ok('E4 单聊强退 text ⇒ D6 判据翻红（markdown 超链接没了）',
      !(r.sends[0].msgType === 'markdown' && typeof r.sends[0].body === 'string' &&
        r.sends[0].body.indexOf('[▶ 打开视频](') >= 0))
  }

  console.log('\n===============================================')
  if (fail) {
    console.log('[FAIL] 失败 ' + fail + ' 条 / 共 ' + (pass + fail) + ' 条')
    fails.forEach(f => console.log('   - ' + f))
    process.exitCode = 1
  } else {
    console.log('[PASS] 全部通过：' + pass + ' 条断言')
  }
})().catch(e => {
  console.error('[ERROR] 守卫自身抛错：' + (e && e.stack || e))
  process.exitCode = 1
})
