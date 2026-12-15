// 守卫：微信文章「搜到 → 解析 → 发送」全链路（2026-11-07）
//
// 要钉死的四件事：
//   ① 搜狗 /link?url= 只是跳转页，必须还原成 mp.weixin.qq.com/s 原文地址，
//      还原失败如实拒绝，绝不把跳转链接当原文发出去；
//   ② 微信文章的标题/摘要/封面/公众号/时间来自真 HTML，抓不到就 ogOk:false 留空，
//      绝不填「示例标题 / 这是页面描述」；
//   ③ 卡片格式必须带可打开的原文链接（旧版 card 格式把链接丢了），
//      文章卡片走 msg_type=2 Markdown + 「▶ 查看全文」键盘按钮；
//   ④ 发送判权/解析/排版全在服务端重跑，前端只传 url + 目标；MOCK 一律判失败，
//      三级降级不得把同一条消息重复发出去。
//
// 口径：假 fetch / 假库 / 假 QQ 客户端，**require 真实模块真跑**；不用整页计数，
//       async 全部 await；否定断言针对具体契约串，不做空泛的「不得出现」。
const path = require('path')
const fs = require('fs')

const ROOT = path.join(__dirname, '..')
const SRC = path.join(ROOT, 'server', 'src')
const DESK = path.join(ROOT, 'desktop')
const WX_P = path.join(SRC, 'wxArticle.js')
const LP_P = path.join(SRC, 'actions', 'linkparser.js')
const QQ_P = path.join(SRC, 'qqClient.js')
const CARD_P = path.join(SRC, 'subCard.js')
const PAGE_P = path.join(DESK, 'src', 'pages', 'subscribe', 'SubscribeWechatFind.page.tsx')
const CSS_P = path.join(DESK, 'src', 'pages', 'subscribe', 'wxfind.css')
const MAIN_P = path.join(DESK, 'electron', 'main.js')
const PRE_P = path.join(DESK, 'electron', 'preload.js')
const GUARD_P = path.join(DESK, 'electron', 'wxsearch-guard.js')
const ROUTE_P = path.join(DESK, 'src', 'main.tsx')
const WECHAT_P = path.join(DESK, 'src', 'pages', 'subscribe', 'SubscribeWechat.page.tsx')
const SEARCH_P = path.join(DESK, 'src', 'pages', 'subscribe', 'SubscribeWechatAdd.page.tsx')

const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + String(extra).slice(0, 220) : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

const WX_URL = 'https://mp.weixin.qq.com/s?src=11&timestamp=1794013767&signature=TESTSIG&new=1'
const SOGOU_URL = 'https://weixin.sogou.com/link?url=dn9a_TEST_TOKEN'
// 假 webview 的 getURL() 会用到；以前这里是自由变量，只有真被调用才会炸（守卫假绿）
const WX_HOME = 'https://weixin.sogou.com/'   // 2026-11 搜狗微信搜索入口改版后的新首页
const LINK_HTML = [
  '<meta content="always" name="referrer"><script>',
  "setTimeout(function () { var url = '';",
  "url += 'https://mp.'; url += 'weixin.qq.c'; url += 'om/s?src=11';",
  "url += '&timestamp='; url += '1794013767&'; url += 'ver=7073&si';",
  "url += 'gnature=TESTSIG'; url += '&new=1';",
  'url.replace("@", ""); window.location.replace(url) }, 100);',
  '</script>',
].join('\n')
const ART_HTML = [
  '<html><head>',
  '<meta property="og:title" content="祝桥记忆：老街的春天" />',
  '<meta property="og:image" content="http://mmbiz.qpic.cn/mmbiz_jpg/cover/0?wx_fmt=jpeg" />',
  '<meta property="og:description" content="" />',
  '<meta property="og:article:author" content="张三" />',
  '<title></title></head><body>',
  '<h1 class="rich_media_title" id="activity-name">祝桥记忆</h1>',
  '<a id="js_name">航空祝桥</a>',
  '<div id="js_content"><p>说起南汇四大镇，惠南、周浦、大团、新场，几乎无人不知。</p></div>',
  '<script>var ct = "1605255341"; var msg_title = \'备用标题\';</script>',
  '<script>var fake = \'og:title" content="骗子标题"\';</script>',
  '</body></html>',
].join('\n')

function resp(body, extra) {
  return Object.assign({
    status: 200, ok: true,
    headers: { get: () => '', getSetCookie: () => [] },
    text: async () => body,
  }, extra || {})
}
function fakeFetchFactory(log, overrides) {
  const o = overrides || {}
  return async function (url, init) {
    log.push({ url: String(url), init: init || {} })
    if (String(url).indexOf('weixin?type=2') >= 0) {
      return resp('', {
        headers: {
          get: () => '',
          getSetCookie: typeof o.seedCookies === 'undefined'
            ? () => ['SNUID=AAA; path=/', 'SUID=BBB; path=/']
            : o.seedCookies,
        },
      })
    }
    if (String(url).indexOf('/link?url=') >= 0) return resp(o.linkHtml === undefined ? LINK_HTML : o.linkHtml)
    return resp(o.articleHtml === undefined ? ART_HTML : o.articleHtml, {
      headers: { get: (k) => (k === 'content-type' ? 'text/html' : ''), getSetCookie: () => [] },
    })
  }
}

/* ── 极简假库：只实现 linkparser handlers 用到的接口 ── */
function fakeColl() {
  const store = {}
  const collection = (name) => ({
    findOne: async (q) => {
      const rows = store[name] || []
      for (const r of rows) {
        let hit = true
        for (const k in (q || {})) if (r[k] !== q[k]) hit = false
        if (hit) return r
      }
      return null
    },
    find: () => ({ toArray: async () => (store[name] || []).slice() }),
    insertOne: async (r) => { (store[name] = store[name] || []).push(r); return r },
    updateOne: async () => ({}),
  })
  return { collection, store }
}

async function main() {
  const wx = require(WX_P)
  const card = require(CARD_P)

  section('S. 守卫自证')
  const files = [WX_P, LP_P, PAGE_P, CSS_P, MAIN_P, PRE_P, GUARD_P, ROUTE_P, WECHAT_P, SEARCH_P]
  ok('S0 九个源文件全部存在且非空', files.every((p) => fs.existsSync(p) && read(p).length > 200))
  const lpRaw = read(LP_P)
  const pageRaw = read(PAGE_P)
  ok('S1 提取自证：守卫读取的是真实源码（不是空串/固定窗）',
    lpRaw.indexOf('sendArticleCard') > 0 && pageRaw.indexOf('SCAN_SCRIPT') > 0 &&
    lpRaw.length > 12000 && pageRaw.length > 8000)

  section('A. wxArticle：域名判据与纯函数')
  ok('A1 识别搜狗 /link 跳转', wx.isSogouLink(SOGOU_URL) && wx.isSogouLink('https://wx.sogou.com/link?url=x'))
  ok('A2 普通页面 / 微信原文都不算搜狗跳转',
    !wx.isSogouLink('https://example.com/link?url=x') && !wx.isSogouLink(WX_URL))
  ok('A3 识别 mp.weixin.qq.com/s 原文', wx.isWxArticle(WX_URL))
  ok('A4 非微信文章域名一律否', !wx.isWxArticle('https://example.com/s?x=1'))
  ok('A5 封面 http 提升为 https（QQ 不接受 http 图片）',
    wx.httpsify('http://mmbiz.qpic.cn/a.jpg') === 'https://mmbiz.qpic.cn/a.jpg' &&
    wx.httpsify('//mmbiz.qpic.cn/a.jpg') === 'https://mmbiz.qpic.cn/a.jpg')
  ok('A6 HTML 实体还原', wx.decodeHtml('A&amp;B&nbsp;&#39;C&#39;') === "A&B 'C'")
  ok('A7 metaOf 只看 head，不把正文 JS 里的假 og:title 当标题',
    wx.metaOf(ART_HTML, 'og:title') === '祝桥记忆：老街的春天')
  ok('A8 jsVar 能取 var ct / msg_title',
    wx.jsVar(ART_HTML, 'ct') === '1605255341' && wx.jsVar(ART_HTML, 'msg_title') === '备用标题')
  ok('A9 bodySummary 取正文真实文字，不编摘要',
    wx.bodySummary(ART_HTML).indexOf('说起南汇四大镇') === 0)

  section('B. wxArticle：搜狗跳转还原（假 fetch 真跑）')
  {
    const log = []
    const r = await wx.resolveSogouLink(SOGOU_URL, { fetchImpl: fakeFetchFactory(log) })
    ok('B1 还原出 mp.weixin.qq.com/s 原文地址', !!(r && r.url && wx.isWxArticle(r.url)), r && r.url)
    ok('B2 原文地址含签名参数（不是空壳）', !!(r && /signature=TESTSIG/.test(r.url)))
    const seedCall = log.filter((x) => x.url.indexOf('weixin?type=2') >= 0)[0]
    const linkCall = log.filter((x) => x.url.indexOf('/link?url=') >= 0)[0]
    ok('B3 先取 SNUID/SUID cookie，再带 Cookie + Referer 请求跳转页',
      !!seedCall && !!linkCall && /SNUID=AAA/.test(linkCall.init.headers.Cookie || '') &&
      /weixin\.sogou\.com/.test(linkCall.init.headers.Referer || ''))
  }
  {
    const r = await wx.resolveSogouLink(SOGOU_URL, {
      fetchImpl: fakeFetchFactory([], { linkHtml: '<html>请输入验证码 antispider</html>' }),
      cookie: 'SNUID=X',
    })
    ok('B4 反爬页还原失败返回 null（不冒充原文）', r === null)
  }
  {
    const r = await wx.resolveSogouLink(SOGOU_URL, {
      fetchImpl: fakeFetchFactory([], { linkHtml: '<html>没有 url 片段</html>' }), cookie: '',
    })
    ok('B5 拼不出原文地址就返回 null', r === null)
  }
  {
    const r = await wx.resolveSogouLink(SOGOU_URL, {
      cookie: '',
      fetchImpl: async (url) => {
        if (String(url).indexOf('/link?url=') >= 0) return resp(LINK_HTML, {
          headers: { get: () => '', getSetCookie: () => [] },
        })
        return resp('', { headers: { get: (k) => (k === 'set-cookie' ? 'SNUID=CCC; path=/' : ''), getSetCookie: () => [] } })
      },
    })
    ok('B6 getSetCookie 缺失时回落 set-cookie 单串也能还原', !!(r && wx.isWxArticle(r.url)))
  }

  section('C. wxArticle：微信文章解析（假 HTML 真跑）')
  {
    const a = await wx.parseWxArticle(WX_URL, { fetchImpl: fakeFetchFactory([]) })
    ok('C1 ogOk=true 且标题来自 og:title', a.ogOk === true && a.title === '祝桥记忆：老街的春天')
    ok('C2 封面 https 化', /^https:\/\/mmbiz\.qpic\.cn\//.test(a.image), a.image)
    ok('C3 og:description 为空时退到正文真实摘要（不编内容）',
      a.description.indexOf('说起南汇四大镇') === 0, a.description)
    ok('C4 公众号 / 作者 / 发布时间来自页面',
      a.siteName === '航空祝桥' && a.author === '张三' && a.ts === 1605255341000)
  }
  {
    const a = await wx.parseWxArticle(WX_URL, {
      fetchImpl: fakeFetchFactory([], { articleHtml: '<html>环境异常，请去验证</html>' }),
    })
    ok('C5 微信验证页如实标 ogOk:false，且标题/描述留空',
      a.ogOk === false && a.title === '' && a.description === '' && /验证/.test(a.note))
  }
  {
    const a = await wx.parseWxArticle(WX_URL, { fetchImpl: fakeFetchFactory([], { articleHtml: '' }) })
    ok('C6 空页面不编标题', a.ogOk === false && a.title === '')
  }
  {
    const a = await wx.parseWxArticle('https://example.com/s?x=1', { fetchImpl: fakeFetchFactory([]) })
    ok('C7 非微信文章直接拒绝', a.ogOk === false && /不是微信文章链接/.test(a.note))
  }

  section('D. linkparser.doParse：还原 + 判权 + 卡片（假库真跑）')
  {
    // 用真实 wxArticle 的 fetch 注入，不打桩解析函数本身
    const { collection } = fakeColl()
    const deps = { fetchImpl: fakeFetchFactory([]), cookie: 'SNUID=AAA' }
    const r = await (() => {
      const lp = require(LP_P)
      return lp.doParse(collection, { url: SOGOU_URL, groupId: '', wxDeps: deps })
    })()
    const d = r.data
    ok('D1 搜狗跳转被还原，allowed / wxArticle / wxResolved 全对',
      d.allowed === true && d.wxArticle === true && d.wxResolved === true && wx.isWxArticle(d.url))
    ok('D2 平台识别为微信且 ogOk=true', d.platform && d.platform.name === '微信' && d.ogOk === true)
    ok('D3 卡片正文含公众号头部 / 带显式尺寸封面 / 标题，且正文无裸 URL',
      /📢/.test(d.cardMarkdown) && /#480px #300px/.test(d.cardMarkdown) &&
      /祝桥记忆/.test(d.cardMarkdown) && d.cardMarkdown.indexOf('mp.weixin.qq.com') < 0)
    ok('D4 键盘按钮 data 是还原后的微信原文链接',
      !!(d.cardKeyboard && d.cardKeyboard.content.rows[0].buttons[0].action.data === d.url))
    ok('D5 🚨 卡片格式的纯文本兜底必须带可打开的原文链接（旧版把链接丢了）',
      d.message.indexOf(d.url) >= 0)
    ok('D6 作者 / 公众号 / 时间透出', d.author === '张三' && d.siteName === '航空祝桥' && d.ts === 1605255341000)
  }
  {
    const { collection } = fakeColl()
    const lp = require(LP_P)
    const r = await lp.doParse(collection, {
      url: SOGOU_URL, groupId: '',
      wxDeps: { fetchImpl: fakeFetchFactory([], { linkHtml: '<html>请输入验证码</html>' }), cookie: '' },
    })
    ok('D7 还原失败如实拒绝，并指引用 mp.weixin.qq.com 原文链接',
      r.data.allowed === false && /mp\.weixin\.qq\.com/.test(r.data.reason) && r.data.wxResolved === false)
  }
  {
    const { collection } = fakeColl()
    const lp = require(LP_P)
    const r = await lp.doParse(collection, { url: 'https://unknown-site-xyz-000.example/a', groupId: '' })
    ok('D8 白名单外的域名仍被拦截（没有借微信链路开后门）',
      r.data.allowed === false && /白名单/.test(r.data.reason))
  }
  {
    const lp = require(LP_P)
    const info = { title: 'T', description: 'D', url: WX_URL, favicon: 'f', author: 'A' }
    const md = lp.buildMessage(info, { format: 'card', showTitle: true, showDescription: true, showFavicon: false }, null)
    ok('D9 buildMessage 的 card 格式含链接与作者', md.indexOf(WX_URL) >= 0 && md.indexOf('A') >= 0)
  }
  {
    const lp = require(LP_P)
    const c = lp.buildArticleCard({ image: 'https://mmbiz.qpic.cn/a.jpg', wxAccount: '航空祝桥', title: '祝桥记忆', url: WX_URL, ts: 1605255341000 })
    ok('D10 文章卡片与订阅卡片共用同一构造器（头部 / 按钮文案一致）',
      /📢 航空祝桥 发布了新文章/.test(c.markdown) && c.keyboard.content.rows[0].buttons[0].render_data.label === '▶ 查看全文')
    ok('D11 subCard 的 imgMdOk 只收带尺寸的 https 封面',
      card.imgMdOk(c.markdown.split('\n')[1]) !== '' && card.imgMdOk('![封面](https://x/a.jpg)') === '')
  }

  section('E. linkparser/sendArticleCard：假 QQ 客户端真跑')
  // 注入假 qqClient：linkparser handler 内部 require('../qqClient') 会命中同一路径
  const calls = []
  const fakeQq = {
    async sendGroupMessage(target, body) { calls.push({ kind: 'group', target, body }); return qqResult(target, body) },
    async sendChannelMessage(target, body) { calls.push({ kind: 'channel', target, body }); return qqResult(target, body) },
  }
  let qqMode = 'ok'
  function qqResult(_target, body) {
    if (qqMode === 'mock') return { ok: true, configured: false, data: { message_id: 'mock_x' } }
    if (qqMode === 'card-reject') {
      return typeof body === 'object'
        ? { ok: false, error: '11253 平台未开放 Markdown' }
        : { ok: true, configured: true, data: { message_id: 'MID_TEXT' } }
    }
    return { ok: true, configured: true, data: { message_id: 'MID' } }
  }
  const origCache = require.cache[QQ_P]
  require.cache[QQ_P] = { id: QQ_P, filename: QQ_P, loaded: true, exports: fakeQq }
  const handlers = {}
  const lp = require(LP_P)
  lp.regAll((name, fn) => { handlers[name] = fn })
  const ctx = (payload, user) => ({
    user: user === undefined ? { uid: 'u1', botAppId: '1903408736' } : user,
    payload: payload || {},
    coll: fakeColl().collection,
  })
  // 解析走真实 wxArticle + 假 fetch，避免外网
  const oldResolve = wx.resolveSogouLink
  const oldParse = wx.parseWxArticle
  wx.resolveSogouLink = async () => ({ url: WX_URL, note: '' })
  wx.parseWxArticle = async () => ({
    ogOk: true, note: '', title: '祝桥记忆：老街的春天', description: '说起南汇四大镇……',
    image: 'https://mmbiz.qpic.cn/cover.jpg', siteName: '航空祝桥', author: '张三', ts: 1605255341000, url: WX_URL,
  })
  try {
    calls.length = 0; qqMode = 'ok'
    let res = await handlers['linkparser/sendArticleCard'](ctx({ url: SOGOU_URL, targetType: 'group', groupId: 'G1', markdown: 'FAKE_FROM_FRONTEND' }))
    ok('E1 成功：msgId / mode=card / keyboard=true', res.ok === true && res.data.msgId === 'MID' && res.data.mode === 'card' && res.data.keyboard === true)
    ok('E2 发送的是结构化 Markdown + 键盘 + content 空（不是纯文本）',
      calls.length === 1 && calls[0].kind === 'group' && calls[0].target === 'G1' &&
      typeof calls[0].body === 'object' && calls[0].body.content === '' &&
      /📢/.test(calls[0].body.markdown) && !!calls[0].body.keyboard)
    ok('E3 🚨 前端伪造的 markdown 不被采用（判权/排版全在服务端重跑）',
      JSON.stringify(calls[0].body).indexOf('FAKE_FROM_FRONTEND') < 0)
    ok('E4 回传实际发出的正文 + 文章元数据',
      res.data.md === calls[0].body.markdown && res.data.article.url === WX_URL && res.data.article.title === '祝桥记忆：老街的春天')

    calls.length = 0
    res = await handlers['linkparser/sendArticleCard'](ctx({ url: WX_URL, targetType: 'channel', channelId: 'C1' }))
    ok('E5 子频道目标走 sendChannelMessage（不带 msg_type）',
      res.ok === true && calls.length >= 1 && calls[0].kind === 'channel' && calls[0].target === 'C1' &&
      calls[0].body && calls[0].body.msg_type === undefined)

    calls.length = 0; qqMode = 'mock'
    res = await handlers['linkparser/sendArticleCard'](ctx({ url: WX_URL, targetType: 'group', groupId: 'G1' }))
    ok('E6 🚨 MOCK 一律判失败、不降级不假绿，且只发一次',
      res.ok === false && res.code === 502 && /MOCK/.test(res.message) && calls.length === 1)
    ok('E7 失败响应带可复制正文 data.md', !!(res.data && res.data.md && res.data.md.indexOf(WX_URL) >= 0))

    calls.length = 0; qqMode = 'card-reject'
    res = await handlers['linkparser/sendArticleCard'](ctx({ url: WX_URL, targetType: 'group', groupId: 'G1' }))
    ok('E8 Markdown 被平台拒收时三级降级到纯文本（成功即停，不重复发）',
      res.ok === true && res.data.mode === 'text' && res.data.keyboard === false && calls.length === 3)
    ok('E9 纯文本兜底里含原文链接', String(calls[2].body).indexOf(WX_URL) >= 0)

    qqMode = 'ok'
    res = await handlers['linkparser/sendArticleCard'](ctx({ url: WX_URL, targetType: 'group', groupId: '' }))
    ok('E10 未选目标不发消息', res.ok === false && res.code === 400 && /目标/.test(res.message))
    res = await handlers['linkparser/sendArticleCard'](ctx({ url: 'not-a-url', targetType: 'group', groupId: 'G1' }))
    ok('E11 非 http(s) 链接不发消息', res.ok === false && res.code === 400)
    res = await handlers['linkparser/sendArticleCard'](ctx({ url: WX_URL, targetType: 'group', groupId: 'G1' }, null))
    ok('E12 未登录 401 门控', res.ok === false && res.code === 401)
  } finally {
    wx.resolveSogouLink = oldResolve
    wx.parseWxArticle = oldParse
    if (origCache) require.cache[QQ_P] = origCache
    else delete require.cache[QQ_P]
  }

  section('F. Electron / 前端：内嵌页白名单与入口（源码契约）')
  const guard = require(GUARD_P)
  ok('F1 搜狗白名单放行首页与文章搜索页',
    guard.isUrlAllowed('https://wx.sogou.com/pcindex/') &&
    guard.isUrlAllowed('https://weixin.sogou.com/weixin?type=2&query=abc') &&
    guard.isUrlAllowed('https://mp.weixin.qq.com/s?x=1'))
  ok('F2 白名单拒绝第三方 / 危险协议',
    !guard.isUrlAllowed('https://evil.example.com/link?url=x') &&
    !guard.isUrlAllowed('javascript:alert(1)') && !guard.isUrlAllowed('file:///c/x'))
  const main = read(MAIN_P), pre = read(PRE_P)
  ok('F3 主进程两套白名单独立判权（附加 webview / 导航 / 弹窗）',
    /wxGuard\.isUrlAllowed\(params\.src\)/.test(main) &&
    /will-navigate[\s\S]{0,300}qqGuard\.isUrlAllowed\(url\)[\s\S]{0,200}isWxGuest/.test(main) &&
    /isWxGuest\(contents\)/.test(main))
  ok('F4 主进程新增 wxsearch 通道且做 sender 校验',
    /wxsearch\/check-url[\s\S]{0,200}event\.sender\s*!==\s*mainWindow\.webContents/.test(main) &&
    /wxsearch\/open-external/.test(main))
  ok('F5 preload 暴露 wxCheckUrl / wxOpenExternal（不复用登录页通道）',
    /wxCheckUrl:\s*\(url\)\s*=>\s*ipcRenderer\.invoke\('wxsearch\/check-url',\s*url\)/.test(pre) &&
    /wxOpenExternal:\s*\(url\)\s*=>\s*ipcRenderer\.invoke\('wxsearch\/open-external',\s*url\)/.test(pre))
  const page = read(PAGE_P), css = read(CSS_P), routes = read(ROUTE_P)
  ok('F6 路由已注册 /subscribe/wechat/find',
    /import\s*\{ SubscribeWechatFindPage \}/.test(routes) &&
    /registerRoute\('\/subscribe\/wechat\/find',\s*SubscribeWechatFindPage\)/.test(routes))
  ok('F7 公众号页 / 搜索页都有「搜文章」入口且目标参数走 encodeURIComponent',
    /openFind\(\)/.test(read(WECHAT_P)) && /openFind\(\)/.test(read(SEARCH_P)) &&
    /encodeURIComponent\(this\.data\.tId\)/.test(read(WECHAT_P)) &&
    /搜文章 · 解析 · 发送/.test(read(SEARCH_P)))
  // 否定断言先剔注释（行注释 + JSX {/* */} + 块注释）并自证保留 ≥60%，
  // 否则源码注释里复述 markdown 写法会自命中，守卫自己先假红。
  const pageNoComments = page
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  ok('F8 剔除注释后页头说明不写 markdown **（JSX 不渲染粗体）',
    pageNoComments.length > page.length * 0.6 &&
    read(SEARCH_P).indexOf('配置的**自建文章服务**') < 0 && pageNoComments.indexOf('**') < 0,
    '剔注释后保留 ' + Math.round(pageNoComments.length / page.length * 100) + '%')
  ok('F9 内嵌页用独立 partition + 首页 src，且浏览器预览不假装已加载',
    /persist:wxsearch/.test(page) && /WX_HOME/.test(page) &&
    /d\.isElectron/.test(page) && /内嵌浏览器仅打包后的桌面客户端可用/.test(page))
  ok('F10 渲染侧 loadURL 前再过一次白名单（显式 loadURL 不触发 will-navigate）',
    /api\.wxCheckUrl/.test(page) && /wxCheckUrl/.test(pre))
  ok('F11 只读 DOM 扫描：不点击 / 不读 cookie / 不发请求',
    /不点击、不改 DOM、不读 cookie/.test(page) &&
    /querySelectorAll\('a\[href\]'\)/.test(page) &&
    !/document\.cookie|\.click\(\)|fetch\(/.test(page.slice(page.indexOf('SCAN_SCRIPT'), page.indexOf('function normalizeLink'))))
  ok('F12 剪贴板只在用户点按钮时读，不自动轮询',
    /async fromClipboard\(\)/.test(page) && !/setInterval/.test(page))
  ok('F13 相对 /link?url= 归一成绝对地址（新入口域名 www.sogou.com）',
    page.indexOf("return 'https://www.sogou.com' + s") >= 0 && /link\\\?url=/.test(page))
  ok('F14 前端只传 url + 目标，不自己拼卡片正文',
    /call\('linkparser\/parse'/.test(page) && /callAuto\('linkparser\/sendArticleCard'/.test(page) &&
    !/markdown:\s*'\*\*/.test(page))
  ok('F15 不伪造解析结果 / 不使用错误红底标记未选中项',
    page.indexOf('示例标题') < 0 && page.indexOf('这是页面描述') < 0 &&
    !/badge bad/.test(page) && /ogOk === false/.test(page))
  ok('F16 事件方法只接 (e) 单参数、dataset 走 data-*',
    /async doSend\(e\?: any\)/.test(page) && /data-url=\{x\.url\}/.test(page) &&
    !/\(ctx, e\)/.test(page))
  ok('F17 版式用 .psh-row / .wxf-*，不嵌 .field、不用 .grid 当分栏',
    /className="psh-row"/.test(page) && /className="wxf-card"/.test(page) &&
    !/className="field"/.test(page) && !/className="grid"/.test(page))
  ok('F18 CSS 全部走纸语变量、无硬编码色值',
    /var\(--border\)/.test(css) && !/#1c1c33|#07c160|#e6a23c|#[0-9a-fA-F]{6}/.test(css))

  section('G. 服务端：新增 action 与诚实降级')
  ok('G1 sendArticleCard 已注册且共用 doParse（判权/解析同源）',
    /reg\('linkparser\/sendArticleCard'/.test(lpRaw) &&
    /sendArticleCard[\s\S]{0,900}doParse\(coll/.test(lpRaw))
  ok('G2 doParse 先还原搜狗跳转，失败不拿跳转页冒充原文',
    /wxArticle\.resolveSogouLink\(url, opts\.wxDeps\)/.test(lpRaw) &&
    /搜狗跳转链接未能还原为微信原文地址/.test(lpRaw))
  ok('G3 微信文章走 wxArticle.parseWxArticle，抓不到如实 ogOk:false',
    /wxArticle\.parseWxArticle\(finalUrl, opts\.wxDeps\)/.test(lpRaw) &&
    /og\.note/.test(lpRaw))
  ok('G4 卡片发送三级降级且 MOCK 当场失败，不重复发',
    /configured === false/.test(lpRaw) && /mode: 'no-cover'/.test(lpRaw) && /mode: 'text'/.test(lpRaw))
  ok('G5 旧 linkparser/sendPreview 仍是纯文本测试发送（零回归）',
    /reg\('linkparser\/sendPreview'/.test(lpRaw) &&
    /qq\.sendGroupMessage\(groupId, d\.message\)/.test(lpRaw))

  // ───────────────────────────────────────────────────────────────────────
  // H/I/J/K（2026-11-07 第二轮）：用户实拍反馈
  //   ① 内嵌页太小 / 有横向滚动条 → 加高 + 全宽展开 + 原生缩放；
  //   ② 点文章跳系统浏览器 → 白名单内回同一 webview，站外拦截不跳出；
  //   ③ 「读取本页文章链接」只给出裸 URL /（该条没有可见标题）→ 结构化
  //      提取标题 / 摘要 / 公众号 / 日期 / 封面，按截图 4 的简约卡片展示。
  // 判据：SCAN_SCRIPT 用 vm + 假 DOM 真跑；页面用 ts.transpileModule → vm
  //      真跑渲染树与事件方法；主进程/preload 用真实源码契约。
  // ───────────────────────────────────────────────────────────────────────
  const vm = require('vm')
  const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))
  const mainRaw = read(MAIN_P), preRaw = read(PRE_P)

  section('H. SCAN_SCRIPT：vm + 假 DOM 真跑（结构化结果条目）')
  const scanMatch = pageRaw.match(/const SCAN_SCRIPT = `([\s\S]*?)`/)
  const scanBody = scanMatch ? scanMatch[1] : ''
  // 页面里 SCAN_SCRIPT 是 TS 模板字符串，提取到的是「带转义的源码」；
  // 先按模板字符串求值一次拿到浏览器真正执行的 JS（\\s → \s，\\/ → \/），
  // 否则 vm 会把双反斜杠当正则标志，守卫自己先崩。
  let scanSrc = ''
  try { scanSrc = String(vm.runInNewContext('`' + scanBody + '`', {})) } catch (e) { scanSrc = '' }
  ok('H0 提取自证：拿到非空 SCAN_SCRIPT 源码（不是空串/固定窗）',
    scanSrc.length > 1500 && /querySelectorAll/.test(scanSrc) && /JSON\.stringify\(out\)/.test(scanSrc),
    '长度 ' + scanSrc.length)

  function fakeNode(opts) {
    const o = opts || {}
    const n = {
      tag: o.tag || 'div', cls: o.cls || '', attrs: o.attrs || {},
      text: o.text || '', kids: o.kids || [], parent: null, parentElement: null,
    }
    n.getAttribute = (k) => (k === 'class' ? n.cls :
      (Object.prototype.hasOwnProperty.call(n.attrs, k) ? n.attrs[k] : ''))
    Object.defineProperty(n, 'className', { get: () => n.cls })
    Object.defineProperty(n, 'innerText', { get: () => n.text })
    Object.defineProperty(n, 'textContent', {
      get: () => n.text + (n.kids.length ? ' ' + n.kids.map((k) => k.textContent).join(' ') : ''),
    })
    for (const k of n.kids) { k.parent = n; k.parentElement = n }
    n.querySelector = (sel) => queryAll(n, sel)[0] || null
    n.querySelectorAll = (sel) => queryAll(n, sel)
    n.closest = (sel) => {
      let p = n.parent
      while (p) { if (compoundMatch(p, sel)) return p; p = p.parent }
      return null
    }
    return n
  }
  function compoundMatch(n, part) {
    let rest = String(part || '').trim(), tag = ''
    const tm = rest.match(/^[a-zA-Z0-9]+/)
    if (tm) { tag = tm[0].toLowerCase(); rest = rest.slice(tm[0].length) }
    const classes = [], attrs = []
    const re = /\.([\w-]+)|\[([\w-]+)(?:\*=\s*["']?([^\]"']*)["']?)?\]/g
    let m
    while ((m = re.exec(rest))) {
      if (m[1]) classes.push(m[1])
      else if (m[2]) attrs.push({ name: m[2], contains: m[3] === undefined ? null : m[3] })
    }
    if (tag && n.tag.toLowerCase() !== tag) return false
    const own = String(n.cls).split(/\s+/)
    for (const c of classes) if (own.indexOf(c) < 0) return false
    for (const a of attrs) {
      const v = n.getAttribute(a.name)
      if (!v) return false
      if (a.contains !== null && v.indexOf(a.contains) < 0) return false
    }
    return true
  }
  function descendantMatch(n, sel) {
    const parts = String(sel).trim().split(/\s+/)
    if (!compoundMatch(n, parts[parts.length - 1])) return false
    let p = n.parent, i = parts.length - 2
    while (p && i >= 0) { if (compoundMatch(p, parts[i])) i--; p = p.parent }
    return i < 0
  }
  function descendants(root) {
    const out = []
    ;(function walk(n) { for (const k of n.kids) { out.push(k); walk(k) } })(root)
    return out
  }
  function queryAll(root, sel) {
    const sels = String(sel).split(',').map((s) => s.trim()).filter(Boolean)
    return descendants(root).filter((k) => sels.some((s) => descendantMatch(k, s)))
  }
  function makeDoc(boxes, anchors) {
    return {
      querySelectorAll: (sel) => {
        if (sel === 'a[href]') return anchors.slice()
        if (/news-list|vrwrap|news-box|result-item|txt-box/.test(sel)) return boxes.slice()
        return []
      },
      querySelector: () => null,
    }
  }
  function runScan(doc) {
    const sandbox = {
      document: doc,
      location: { href: 'https://weixin.sogou.com/weixin?type=2&query=%E7%A5%9D%E6%A1%A5' },
      URL, Date, JSON, Math, String, Number, Object, Array, RegExp, Boolean,
    }
    const raw = vm.runInNewContext(scanSrc, sandbox, { filename: 'SCAN_SCRIPT' })
    return JSON.parse(String(raw || '[]'))
  }
  function sogouDoc() {
    const a1 = fakeNode({ tag: 'a', attrs: { href: '/link?url=dn9a_AAA&type=2&query=x' }, text: '【祝桥记忆】祝桥1936' })
    const img1 = fakeNode({ tag: 'img', attrs: { src: 'http://img01.sogoucdn.com/a.jpg' } })
    const aImg1 = fakeNode({ tag: 'a', attrs: { href: '/link?url=dn9a_AAA2&type=2&query=x' }, kids: [img1] })
    const imgBox1 = fakeNode({ tag: 'div', cls: 'img-box', kids: [aImg1] })
    const p1 = fakeNode({ tag: 'p', cls: 'txt-info', text: '祝桥工商业兴起祝桥的历史不能和四大镇比，它的商业起步很晚。' })
    const sp1 = fakeNode({ tag: 'div', cls: 's-p', kids: [
      fakeNode({ tag: 'a', cls: 'account', text: '航空祝桥' }),
      fakeNode({ tag: 'span', cls: 'date', text: '2020-11-13' }),
    ] })
    const txt1 = fakeNode({ tag: 'div', cls: 'txt-box', kids: [fakeNode({ tag: 'h3', kids: [a1] }), p1, sp1] })
    const li1 = fakeNode({ tag: 'li', kids: [imgBox1, txt1] })

    const a2 = fakeNode({ tag: 'a', attrs: { href: 'https://mp.weixin.qq.com/s?__biz=abc&mid=1' }, text: '祝桥未来都要卖6万,市区房价的竞争力还有没有?' })
    const img2 = fakeNode({ tag: 'img', attrs: { src: '//img02.sogoucdn.com/b.jpg' } })
    const p2 = fakeNode({ tag: 'p', cls: 'txt-info', text: '授权,未经允许不得转载关键词祝桥——郊外环、航空产业城88亿。' })
    // 真实搜狗结果页（2026-11-07 实抓）：公众号名在 span.all-time-y2，
    // 日期只写在 <script>document.write(timeConvert('...'))</script> 里，没有 .account / .date
    const sp2 = fakeNode({ tag: 'div', cls: 's-p', kids: [
      fakeNode({ tag: 'span', cls: 'all-time-y2', text: '一房一万' }),
      fakeNode({ tag: 'span', cls: 's2', kids: [
        fakeNode({ tag: 'script', text: "document.write(timeConvert('1469678400'))" }),
      ] }),
    ] })
    const txt2 = fakeNode({ tag: 'div', cls: 'txt-box', kids: [fakeNode({ tag: 'h3', kids: [a2] }), p2, sp2] })
    const li2 = fakeNode({ tag: 'li', kids: [fakeNode({ tag: 'div', cls: 'img-box', kids: [img2] }), txt2] })

    // 旧版会输出成「（该条没有可见标题）+ 一整串 URL」的裸链接
    const bare = fakeNode({ tag: 'a', attrs: { href: '/link?url=dn9a_BARE' }, text: '' })
    const li3 = fakeNode({ tag: 'li', kids: [bare] })
    return {
      boxes: [li1, txt1, li2, li3], anchors: [a1, aImg1, a2, bare],
      li1, li2, txt1, a1, a2, bare,
    }
  }
  {
    const fx = sogouDoc()
    const out = runScan(makeDoc(fx.boxes, fx.anchors))
    ok('H1 结构化提取：两篇文章，标题 / 摘要 / 公众号 / 日期 / 封面齐全',
      out.length === 2 && out[0].title === '【祝桥记忆】祝桥1936' &&
      /祝桥工商业兴起/.test(out[0].desc) && out[0].account === '航空祝桥' &&
      out[0].date === '2020-11-13' && /^https:\/\/img01\.sogoucdn\.com/.test(out[0].cover),
      JSON.stringify(out).slice(0, 260))
    ok('H2 图片 a / 标题 a / .txt-box 重复指向同一篇，只出一条（不再刷「无可见标题」）',
      out.length === 2 && out.every((x) => !!x.title && !/^（该条/.test(x.title)))
    ok('H3 没有可见标题的裸链接被丢弃，且输出里没有把长 URL 当标题/摘要',
      out.every((x) => !/https?:\/\//.test(x.title) && !/https?:\/\//.test(x.desc)) &&
      out.every((x) => x.url.indexOf('dn9a_BARE') < 0))
    ok('H4 相对 /link 归一绝对、封面 http 提升 https、协议相对封面补全',
      /^https:\/\/weixin\.sogou\.com\/link\?url=/.test(out[0].url) &&
      out[0].host === 'weixin.sogou.com' &&
      out[1].cover === 'https://img02.sogoucdn.com/b.jpg', out[1] && out[1].cover)
    ok('H5 日期既能读 .date，也能从时间戳换算，且格式统一不编造',
      out[0].date === '2020-11-13' && /^\d{4}-\d{2}-\d{2}$/.test(out[1].date) && out[1].account === '一房一万',
      out[1] && out[1].date)
    ok('H6 微信原文链接也能被收进来（不只认搜狗 /link）',
      out[1].url === 'https://mp.weixin.qq.com/s?__biz=abc&mid=1')
  }
  {
    const fx = sogouDoc()
    const out = runScan(makeDoc([], [fx.bare]))
    ok('H7 只有裸链接时如实返回空数组（界面提示手动复制，不造假条目）', out.length === 0)
  }
  {
    const fx = sogouDoc()
    const out = runScan(makeDoc([], [fx.a1]))
    ok('H8 结构化容器没命中时，回退仍从所在 li 里取到标题与摘要',
      out.length === 1 && out[0].title === '【祝桥记忆】祝桥1936' && /祝桥工商业兴起/.test(out[0].desc),
      JSON.stringify(out).slice(0, 200))
  }
  {
    const scanWindow = pageRaw.slice(pageRaw.indexOf('const SCAN_SCRIPT'), pageRaw.indexOf('function normalizeLink'))
    ok('H9 扫描仍是只读：不点击 / 不改 DOM / 不读 cookie / 不发请求',
      !/\.click\(\)|document\.cookie|localStorage|fetch\(|innerHTML\s*=/.test(scanWindow) &&
      /querySelectorAll/.test(scanWindow) && /document\.querySelectorAll\('a\[href\]'\)/.test(scanWindow))
  }
  ok('H10 兼容真实搜狗 DOM：all-time 公众号 / 脚本文本 rawOf / 标题 a 优先',
    scanSrc.indexOf('all-time') >= 0 && scanSrc.indexOf('function rawOf') >= 0 &&
    scanSrc.indexOf('h3 a[href*=') >= 0 && /1\[0-9\]\{9\}/.test(scanSrc))
  ok('H10b iweixin 新结构支持：result-card / data-log / background-image 封面真源',
    scanSrc.indexOf('article.result-card') >= 0 && scanSrc.indexOf("a[data-log]") >= 0 &&
    scanSrc.indexOf('[style*="background-image"]') >= 0 &&
    scanSrc.indexOf('&quot;linkid&quot;:&quot;') >= 0 && scanSrc.indexOf('function addIweixinItem') >= 0)
  {
    // 真跑：iweixin result-card 假 DOM（data-log 解码后的 JSON 属性 + 背景图）
    const aT = fakeNode({ tag: 'a', attrs: { href: 'http://mp.weixin.qq.com/s?__biz=abc&mid=1', 'data-log': '{"linkid":"title"}' }, text: '走进祝桥镇,盘点本地值得打卡的好去处' })
    const aS = fakeNode({ tag: 'a', attrs: { 'data-log': '{"linkid":"summary"}' }, kids: [fakeNode({ tag: 'p', text: '很多浦东周边的朋友都在问,祝桥这边有什么地方可以走走逛逛' })] })
    const aM = fakeNode({ tag: 'a', attrs: { 'data-log': '{"linkid":"metainfo"}' }, kids: [fakeNode({ tag: 'div', kids: [fakeNode({ tag: 'span', text: '城市公园csgy' }), fakeNode({ tag: 'span', text: '2026-10-12' })] })] })
    const bg = fakeNode({ tag: 'div', attrs: { style: 'background-image:url(https://img02.sogoucdn.com/thumb?url=https%3A%2F%2Fmmbiz.qpic.cn%2Fx.jpg&appid=201003&sign=ABC)' } })
    const card = fakeNode({ tag: 'article', cls: 'result-card', kids: [aT, aS, aM, bg] })
    const out = runScan(makeDoc([card], [aT]))
    ok('H12 iweixin result-card 真跑：标题 / 摘要 / 公众号 / 日期 / 封面一次读全（不再只有标题）',
      out.length === 1 && /走进祝桥镇/.test(out[0].title) &&
      /很多浦东周边/.test(out[0].desc) && out[0].account === '城市公园csgy' &&
      out[0].date === '2026-10-12' && /^https:\/\/img02\.sogoucdn\.com\/thumb\?url=/.test(out[0].cover),
      JSON.stringify(out).slice(0, 280))
  }
  {
    const fx = sogouDoc()
    const out = runScan(makeDoc([fx.li2], [fx.a2]))
    ok('H11 按真实结果页结构（span.all-time-y2 + script 时间戳）也能读出公众号与日期',
      out.length === 1 && out[0].account === '一房一万' && /^\d{4}-\d{2}-\d{2}$/.test(out[0].date) &&
      /祝桥未来都要卖6万/.test(out[0].title) && /^https:\/\/img02\.sogoucdn\.com/.test(out[0].cover),
      JSON.stringify(out).slice(0, 240))
  }

  section('I. 页面渲染树 + 事件方法：ts.transpileModule → vm 真跑')
  const js = ts.transpileModule(pageRaw, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const stubs = {
    react: { createElement: h, Fragment: 'fragment', default: { createElement: h } },
'@/components/Icon': { Ico: () => null },
    '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
    '@/wx/page-runtime': { Page: (spec) => spec },
    '@/wx': { wx: { setClipboardData: () => {} } },
    '@/lib/api': { call: async () => ({ ok: true, data: {} }), callAuto: async () => ({ ok: true, data: {} }) },
    './shared': {
      SubNav: () => null, loadTargetOptions: async () => ({ groups: [], channels: [] }),
      targetFromQuery: () => ({ pushTargetType: 'group', pushTargetId: '', label: '' }),
      setLastTarget: () => {}, targetLabelOf: () => '未选择', go: () => {},
    },
    './push.css': {}, './wxfind.css': {},
  }
  let onWxNoticeCb = null, offCalls = 0, resizeCb = null, resizeOff = 0
  // 打桩 setTimeout：守卫只记录定时器，不让它真的在 1.2s 后插队改状态；
  // L 段会断言「搜索 / 翻页确实注册了兜底扫描」，行为仍被真跑覆盖。
  const timers = []
  const fakeSetTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length }
  const fakeWv = { setAttribute() {}, addEventListener() {}, style: {}, getURL: () => WX_HOME }
  const fakeHost = { appendChild() {}, clientWidth: 1000 }
  const uiDoc = {
    getElementById: (id) => (id === 'wx-find-frame' ? fakeHost : null),
    createElement: () => fakeWv,
  }
  const uiWindow = {
    botApi: { isElectron: true, onWxNotice: (cb) => { onWxNoticeCb = cb; return () => { offCalls++ } } },
    addEventListener: (t, cb) => { if (t === 'resize') resizeCb = cb },
    removeEventListener: (t, cb) => {
      if (t === 'resize' && cb === resizeCb) { resizeCb = null; resizeOff++ }
    },
  }
  const sandbox = {
    exports: {}, module: { exports: {} }, console,
    require: (name) => {
      if (Object.prototype.hasOwnProperty.call(stubs, name)) return stubs[name]
      throw new Error('未打桩的模块: ' + name)
    },
    setTimeout: fakeSetTimeout, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp,
    document: uiDoc,
    window: uiWindow,
  }
  vm.runInNewContext(js, sandbox, { filename: 'SubscribeWechatFind.page.tsx' })
  const spec = sandbox.module.exports.SubscribeWechatFindPage || sandbox.exports.SubscribeWechatFindPage
  ok('I0 真跑拿到 Page spec 且方法数 ≥ 20', !!spec && Object.keys(spec).length >= 20,
    spec && Object.keys(spec).length)

  const sample = {
    title: '【祝桥记忆】祝桥1936', desc: '祝桥工商业兴起祝桥的历史不能和四大镇比，它的商业起步很晚。',
    account: '航空祝桥', date: '2020-11-13',
    cover: 'https://img01.sogoucdn.com/a.jpg',
    url: 'https://weixin.sogou.com/link?url=dn9a_AAA', host: 'weixin.sogou.com',
  }
  const uiCtx = Object.assign({}, spec, {
    data: Object.assign({}, spec.data, {
      links: [sample], isElectron: true, frameLarge: true, webZoom: 1.2, webNotice: '站外链接已拦截',
    }),
  })
  const tree = spec.render(uiCtx)
  const nodes = [], texts = []
  ;(function walk(n) {
    if (n === null || n === undefined || typeof n === 'boolean') return
    if (Array.isArray(n)) { n.forEach(walk); return }
    if (typeof n === 'string' || typeof n === 'number') { texts.push(String(n)); return }
    if (typeof n === 'object' && (n.props || n.type)) {
      nodes.push(n)
      if (n.children) n.children.forEach(walk)
      if (n.props && n.props.children !== undefined) walk(n.props.children)
    }
  })(tree)
  const byClass = (c) => nodes.filter((n) => typeof n.props.className === 'string' && n.props.className.split(' ').indexOf(c) >= 0)
  ok('I1 结果卡片按截图 4 渲染标题 / 两行摘要 / 来源日期',
    byClass('wxf-link-title').length === 1 && byClass('wxf-link-title')[0].children[0] === sample.title &&
    byClass('wxf-link-desc').length === 1 && byClass('wxf-link-desc')[0].children[0] === sample.desc &&
    texts.indexOf(sample.account) >= 0 && texts.indexOf(sample.date) >= 0)
  ok('I2 封面缩略图渲染且没有把整串 URL 铺成可见文本',
    byClass('wxf-link-cover').length === 1 && byClass('wxf-link-cover')[0].props.src === sample.cover &&
    texts.indexOf(sample.url) < 0 && texts.indexOf(sample.host) >= 0)
  ok('I3 长 URL 只留在 data-url / title 属性里，三个操作按钮仍绑定真实方法',
    nodes.filter((n) => n.props['data-url'] === sample.url && n.props.onClick === uiCtx.doSend).length === 1 &&
    nodes.filter((n) => n.props['data-url'] === sample.url && n.props.onClick === uiCtx.pickLink).length === 1 &&
    nodes.filter((n) => n.props['data-url'] === sample.url && n.props.onClick === uiCtx.copyLink).length === 1 &&
    !!nodes.filter((n) => n.props.className === 'wxf-link-host' && n.props.title === sample.url)[0])
  ok('I4 展开态浮层 + 收起按钮 + 缩放条都真实渲染且绑到方法',
    byClass('is-expanded').length === 1 && byClass('wxf-float-bar').length === 1 &&
    nodes.filter((n) => n.props.onClick === uiCtx.toggleFrame).length >= 2 &&
    nodes.filter((n) => n.props.onClick === uiCtx.zoomWeb && n.props['data-step'] === '-0.1').length === 1 &&
    nodes.filter((n) => n.props.onClick === uiCtx.zoomWeb && n.props['data-step'] === '0.1').length === 1 &&
    nodes.filter((n) => n.props.onClick === uiCtx.zoomWeb && n.props['data-reset'] === '1').length === 1 &&
    texts.indexOf('120%') >= 0)
  ok('I5 页头说明改成「留在软件内」，不再写会跳出系统浏览器',
    pageRaw.indexOf('点开文章会在系统浏览器打开') < 0 && /留在软件内/.test(pageRaw) &&
    /站外链接会被拦截并提示/.test(pageRaw))

  function makeInst(over, wv) {
    const patches = [], notices = []
    // I/L/N 段模拟的是桌面客户端（沙箱 botApi.isElectron=true），旧代码默认取
    // spec.data.isElectron=false 只是恰好没用到；网页版新增服务端搜索分支后必须显式给 true，
    // 否则会把桌面用例跑进网页降级路径，造成假红。
    const inst = Object.assign({}, spec, {
      data: Object.assign({}, spec.data, { isElectron: true }, over || {}), patches, notices,
      setData(p) { patches.push(p); Object.keys(p).forEach((k) => { inst.data[k] = p[k] }) },
      say(t) { notices.push(String(t)) },
      webview: () => wv,
    })
    return inst
  }
  {
    const zoomCalls = []
    const wv = { setZoomFactor: (z) => zoomCalls.push(z) }
    const inst = makeInst({ webZoom: 1 }, wv)
    inst.zoomWeb({ currentTarget: { dataset: { step: '0.1' } } })
    ok('I6 放大真调 webview.setZoomFactor 且同步写回 webZoom',
      zoomCalls[0] === 1.1 && inst.data.webZoom === 1.1, zoomCalls)
    inst.zoomWeb({ currentTarget: { dataset: { step: '5' } } })
    ok('I7 缩放上限 1.6，不会无限放大', zoomCalls[1] === 1.6 && inst.data.webZoom === 1.6)
    inst.zoomWeb({ currentTarget: { dataset: { reset: '1' } } })
    ok('I8 「还原」回到 100%', zoomCalls[2] === 1 && inst.data.webZoom === 1)
    const noZoom = makeInst({ webZoom: 1 }, {})
    noZoom.zoomWeb({ currentTarget: { dataset: { step: '0.1' } } })
    ok('I9 客户端不支持缩放时如实提示、不假绿',
      noZoom.data.webZoom === 1 && /不支持/.test(noZoom.notices.join(' ')))
    const t = makeInst({ frameLarge: false }, {})
    t.toggleFrame()
    ok('I10 「展开 / 收起」真改状态', t.data.frameLarge === true)
  }
  {
    const inst = makeInst({ webNotice: '', webStatus: '' }, null)
    spec.mountWeb.call(inst)
    ok('I11 mountWeb 真注册主进程拦截提示通道', typeof onWxNoticeCb === 'function')
    if (typeof onWxNoticeCb === 'function') onWxNoticeCb({ text: '站外链接已拦截' })
    ok('I12 拦截提示写进 webNotice / webStatus / 消息条，页面卸载会退订',
      inst.data.webNotice === '站外链接已拦截' && inst.data.webStatus === '站外链接已拦截' &&
      /站外链接已拦截/.test(inst.notices.join(' ')))
    spec.onUnload.call(inst)
    ok('I13 onUnload 退订监听，不给已销毁实例发通知', offCalls === 1)
  }

  section('I2. 内嵌页铺满与自动适配（第三轮：vm 真跑方法，不只看源码字符串）')
  {
    const zoomCalls = []
    const wv = { setZoomFactor: (z) => zoomCalls.push(z) }
    const inst = makeInst({ webZoom: 1, zoomAuto: true }, wv)
    inst.fitZoom(wv)
    ok('I14 1000px 容器按 1040px 版式算出 0.95 并真调 setZoomFactor',
      zoomCalls[0] === 0.95 && inst.data.webZoom === 0.95, zoomCalls)
    fakeHost.clientWidth = 1400
    inst.fitZoom(wv)
    ok('I15 容器够宽时保持 100%，不把页面无谓缩小',
      zoomCalls[1] === 1 && inst.data.webZoom === 1, zoomCalls)
    fakeHost.clientWidth = 520
    inst.fitZoom(wv)
    ok('I16 极窄容器夹到 0.75 下限，不会缩到看不清',
      zoomCalls[2] === 0.75 && inst.data.webZoom === 0.75, zoomCalls)
    fakeHost.clientWidth = 1000

    const manual = makeInst({ webZoom: 1, zoomAuto: true }, wv)
    manual.zoomWeb({ currentTarget: { dataset: { step: '0.1' } } })
    ok('I17 手动缩放退出自动模式并同步写回比例',
      manual.data.zoomAuto === false && manual.data.webZoom === 1.1)
    const before = zoomCalls.length
    manual.fitZoom(wv)
    ok('I18 手动模式下自动适配不再覆盖用户选择的比例',
      zoomCalls.length === before && manual.data.webZoom === 1.1, zoomCalls)
    manual.fitWeb()
    ok('I19 「适应宽度」回到自动模式并重新真调一次适配',
      manual.data.zoomAuto === true && manual.data.webZoom === 0.95 &&
      zoomCalls[zoomCalls.length - 1] === 0.95, zoomCalls)
    manual.zoomWeb({ currentTarget: { dataset: { reset: '1' } } })
    ok('I20 「还原」回到 100% 且保持手动模式',
      manual.data.webZoom === 1 && manual.data.zoomAuto === false &&
      zoomCalls[zoomCalls.length - 1] === 1, zoomCalls)

    const rs = makeInst({ webZoom: 1, zoomAuto: true }, null)
    spec.mountWeb.call(rs)
    ok('I21 mountWeb 真注册 resize 监听（不是只在源码里写一串）', typeof resizeCb === 'function')
    rs.webview = () => wv
    if (typeof resizeCb === 'function') resizeCb()
    ok('I22 resize 回调真跑自动适配，展开 / 缩放窗口后不留横向滚动条',
      rs.data.webZoom === 0.95 && zoomCalls[zoomCalls.length - 1] === 0.95, zoomCalls)
    spec.onUnload.call(rs)
    ok('I23 onUnload 真退订 resize，不给已销毁实例继续算缩放',
      resizeCb === null && resizeOff >= 1, resizeOff)

    const noZoom = makeInst({ webZoom: 1, zoomAuto: true }, {})
    noZoom.fitZoom()
    ok('I24 客户端不支持 setZoomFactor 时如实不动作、不假绿',
      noZoom.data.webZoom === 1 && noZoom.notices.length === 0)
  }

  section('J. 主进程 / preload：点击文章留在软件内')
  const wxPopupBody = (function () {
    const i = mainRaw.indexOf('function wxPopup'), j = i < 0 ? -1 : mainRaw.indexOf('function navigateOut', i)
    return i >= 0 && j > i ? mainRaw.slice(i, j) : ''
  })()
  ok('J1 wxPopup 白名单内回到同一个 webview（loadURL），且函数体里没有 shell.openExternal',
    wxPopupBody.length > 200 && /wxGuard\.isUrlAllowed\(url\)/.test(wxPopupBody) &&
    /contents\.loadURL\(url\)/.test(wxPopupBody) && /action: 'deny'/.test(wxPopupBody) &&
    !/shell\.openExternal/.test(wxPopupBody))
  ok('J2 弹窗分支对 wxGuest 走 wxPopup，QQ 来宾仍保留最小权限新窗',
    /setWindowOpenHandler[\s\S]{0,200}isWxGuest\(contents\)\)\s*return wxPopup\(contents, url\)/.test(mainRaw) &&
    /setWindowOpenHandler[\s\S]{0,500}overrideBrowserWindowOptions/.test(mainRaw))
  ok('J3 站外导航统一走 navigateOut：搜狗只提示，QQ 来宾才交系统浏览器',
    /will-navigate[\s\S]{0,300}event\.preventDefault\(\)[\s\S]{0,80}navigateOut\(contents, url\)/.test(mainRaw) &&
    /function navigateOut[\s\S]{0,300}isWxGuest\(contents\)[\s\S]{0,160}notifyWx/.test(mainRaw) &&
    /function navigateOut[\s\S]{0,400}shell\.openExternal\(url\)/.test(mainRaw))
  ok('J4 notifyWx 只发给主窗口且带 windowAlive 门控',
    /function notifyWx[\s\S]{0,200}windowAlive\(\)[\s\S]{0,200}mainWindow\.webContents\.send\('wxsearch\/notice'/.test(mainRaw))
  ok('J5 preload 暴露 onWxNotice 且返回 removeListener 退订函数',
    /onWxNotice:\s*\(cb\)/.test(preRaw) && /ipcRenderer\.on\('wxsearch\/notice', listener\)/.test(preRaw) &&
    /ipcRenderer\.removeListener\('wxsearch\/notice', listener\)/.test(preRaw))
  ok('J6 白名单两套仍独立：wxPopup 不借 qqGuard 放行',
    !/qqGuard/.test(wxPopupBody) && /wxGuard\.isUrlAllowed\(params\.src\)/.test(mainRaw))

  section('K. 内嵌页尺寸与版式（铺满显示区、不写死 inline 高度、不用硬编码色值）')
  ok('K1 框高随视口自适应（≥600px，旧版 660px 兜底），展开态 fixed 全宽铺满',
    /\.wxf-frame\s*\{[\s\S]{0,400}height:\s*660px[\s\S]{0,140}height:\s*clamp\(600px,\s*calc\(100vh - 180px\),\s*920px\)/.test(css) &&
    /\.wxf-frame\.is-expanded\s*\{[\s\S]{0,260}position:\s*fixed[\s\S]{0,180}inset:\s*10px/.test(css))
  ok('K2 🚨 webview 保持 Electron 要求的 display:flex（覆盖成 block 会让来宾页只剩固有高度）',
    !/\.wxf-frame[^{]*webview\s*\{[^}]*display:\s*block/.test(css) &&
    /\.wxf-frame\s*>\s*webview\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column[^}]*flex:\s*1 1 auto[^}]*min-height:\s*0/.test(css) &&
    !/wv\.style\.height|wv\.style\.width/.test(pageRaw))
  ok('K3 页面宽度上限放开到 1280px，不再被 1080px 挤窄',
    /max-width:\s*1280px/.test(css) && !/max-width:\s*1080px/.test(css))
  ok('K4 结果卡片两列网格 116px 封面列，窄屏退化 88px',
    /\.wxf-link\s*\{[\s\S]{0,180}grid-template-columns:\s*minmax\(0, 1fr\) 116px/.test(css) &&
    /@media \(max-width: 860px\)[\s\S]{0,300}\.wxf-link-cover\s*\{\s*width:\s*88px/.test(css))
  ok('K5 CSS 仍全部走纸语变量、无硬编码色值',
    /var\(--border\)/.test(css) && !/#1c1c33|#07c160|#e6a23c|#[0-9a-fA-F]{6}/.test(css))
  ok('K6 frame 自身是 flex 列容器，浮层条改普通 flex item（不再 absolute 盖住 webview）',
    /\.wxf-frame\s*\{[\s\S]{0,220}display:\s*flex;\s*flex-direction:\s*column/.test(css) &&
    /\.wxf-float-bar\s*\{[^}]*position:\s*relative;\s*flex:\s*0 0 44px/.test(css) &&
    !/\.wxf-float-bar\s*\{[^}]*position:\s*absolute/.test(css))
  ok('K7 展开态 webview 仍 flex:1 撑满，不再写 height:auto / position:absolute',
    /\.wxf-frame\.is-expanded\s*>\s*webview\s*\{[^}]*flex:\s*1 1 auto[^}]*min-height:\s*0/.test(css) &&
    !/\.wxf-frame\.is-expanded[^{]*webview\s*\{[^}]*(height:\s*auto|position:\s*absolute)/.test(css))
  ok('K8 浏览器预览态 fallback 也 flex:1 撑满，不露米色空白底',
    /\.wxf-fallback\s*\{[^}]*flex:\s*1 1 auto/.test(css))
  ok('K9 页面把 dom-ready / resize / 展开 / 卸载都接到同一套自动适配逻辑',
    /this\.fitZoom\(wv\)/.test(pageRaw) && /addEventListener\('resize', onResize\)/.test(pageRaw) &&
    /setTimeout\(\(\) => this\.fitZoom\(\), 80\)/.test(pageRaw) &&
    /removeEventListener\('resize', rh\)/.test(pageRaw))
  ok('K10 🚨 隐藏态保持渲染：禁 display:none / height:0，离屏固定尺寸 + opacity:0',
    /\.wxf-frame\.is-hidden\s*\{[^}]*position:\s*fixed[^}]*left:\s*-20000px[^}]*width:\s*1280px[^}]*height:\s*900px[^}]*opacity:\s*0/.test(css) &&
    !/\.wxf-frame\.is-hidden\s*\{[^}]*(display:\s*none|height:\s*0)/.test(css))
  ok('K11 翻页条 flex 换行、页码与状态走纸语变量',
    /\.wxf-pager\s*\{[^}]*display:\s*flex[^}]*flex-wrap:\s*wrap/.test(css) &&
    /\.wxf-pager-now\s*\{[^}]*color:\s*var\(--text\)/.test(css))
  ok('K12 翻页 URL 用 page 参数 + ie=utf8，搜索重置与跨页累积都在页面内',
    /&page='\s*\+\s*p/.test(pageRaw) && /&ie=utf8'/.test(pageRaw) &&
    /links:\s*\[\][\s\S]{0,140}pendingScan:\s*true/.test(pageRaw) &&
    // 去重逻辑抽成 mergeLinks 后，仍必须真做 url / 标题双重去重并 push
    /function mergeLinks\(/.test(pageRaw) && /seen\[k\] = 1; merged\.push\(x\)/.test(pageRaw) &&
    /merged\.some\(\(y: any\) => String\(y\.title \|\| ''\) === t\)/.test(pageRaw))
  ok('K14 网页版降级：搜文章走服务端只读搜索，纯内嵌控件仅在桌面端渲染',
    /call\('linkparser\/wxSearch',\s*\{\s*keyword:\s*kw,\s*page\s*\}\)/.test(pageRaw) &&
    /async webSearch\(page: number, keepOld: boolean\)/.test(pageRaw) &&
    /if \(!this\.data\.isElectron\)[\s\S]{0,160}await this\.webSearch\(1, false\)/.test(pageRaw) &&
    /\{d\.isElectron && \(/.test(pageRaw))
  ok('K13 隐藏态时序兜底：dom-ready 与 did-finish-load 双事件、空结果有限重试',
    /addEventListener\('did-finish-load'/.test(pageRaw) &&
    /addEventListener\('dom-ready'/.test(pageRaw) &&
    /retryOrFinish\('本页暂时没读到文章'\)/.test(pageRaw) &&
    /tries <= 2/.test(pageRaw) && /scanTries: 0/.test(pageRaw))

  section('L. 隐藏内嵌页 + 翻页累积（PAGE_SCRIPT vm 真跑 + 方法链路 vm 真跑）')
  const pageMatch = pageRaw.match(/const PAGE_SCRIPT = `([\s\S]*?)`/)
  const pageBody = pageMatch ? pageMatch[1] : ''
  let pageSrc = ''
  try { pageSrc = String(vm.runInNewContext('`' + pageBody + '`', {})) } catch (e) { pageSrc = '' }
  ok('L0 提取自证：拿到非空 PAGE_SCRIPT，且只做只读分页探测',
    pageSrc.length > 400 && /sogou_next/.test(pageSrc) && /JSON\.stringify\(out\)/.test(pageSrc) &&
    !/\.click\(\)|innerHTML\s*=|fetch\(/.test(pageSrc))

  function pagerDoc(nextPageNo) {
    return {
      getElementById: (id) => id === 'sogou_next'
        ? { getAttribute: (k) => (k === 'href' ? '?query=x&type=2&page=' + nextPageNo + '&ie=utf8' : '') }
        : null,
      querySelectorAll: (sel) => /sogou_page_/.test(sel)
        ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => ({ textContent: String(n) }))
        : [],
      querySelector: (sel) => (sel === '.mun' ? { textContent: '找到约18,324条结果' } : null),
    }
  }
  function runPager(doc) {
    const sb = {
      document: doc, location: { href: 'https://weixin.sogou.com/weixin?type=2&query=x' },
      URL, Date, JSON, Math, String, Number, Object, Array, RegExp, Boolean,
    }
    return JSON.parse(String(vm.runInNewContext(pageSrc, sb, { filename: 'PAGE_SCRIPT' }) || '{}'))
  }
  {
    const p = runPager(pagerDoc(2))
    ok('L1 PAGE_SCRIPT 真跑：读出第 2 页真实链接 / 当前页 / 上限 / 结果总数',
      /[?&]page=2&ie=utf8$/.test(p.nextUrl) && p.current === 1 && p.max === 10 &&
      /18,324/.test(p.total), JSON.stringify(p).slice(0, 220))
    const last = runPager({ getElementById: () => null, querySelectorAll: () => [], querySelector: () => null })
    ok('L2 最后一页没有下一页链接时如实留空，不编页码',
      last.nextUrl === '' && last.max === 10, JSON.stringify(last))
  }
  {
    const loaded = []
    let items = [
      { title: '第1页A', desc: '摘要A', account: '号A', date: '2020-01-01', cover: '', url: 'https://weixin.sogou.com/link?url=AAA', host: 'weixin.sogou.com' },
      { title: '第1页B', desc: '摘要B', account: '号B', date: '2020-01-02', cover: '', url: 'https://weixin.sogou.com/link?url=BBB', host: 'weixin.sogou.com' },
    ]
    let nextNo = 2
    const wv = {
      setZoomFactor() {},
      loadURL: (u) => loaded.push(u),
      getURL: () => WX_HOME,
      executeJavaScript: async (script) => {
        if (/sogou_next/.test(String(script))) return JSON.stringify(runPager(pagerDoc(nextNo)))
        return JSON.stringify(items)
      },
    }
    const inst = makeInst({ keyword: '花卉', links: [], page: 1, maxPage: 10, pendingScan: false, webHidden: true }, wv)
    await spec.doSearch.call(inst)
    ok('L3 搜文章真调 loadURL 到 /iweixin 真源，清空旧列表并挂起自动扫描',
      loaded.length === 1 && /\/iweixin\?tab=weixin_vertical&query=/.test(loaded[0]) &&
      /s_from=result_up/.test(loaded[0]) &&
      inst.data.links.length === 0 && inst.data.page === 1 && inst.data.pendingScan === true, loaded)
    await spec.scanLinks.call(inst)
    ok('L4 第 1 页扫描得到 2 条、pendingScan 清零、上限来自真实分页条',
      inst.data.links.length === 2 && inst.data.pendingScan === false && inst.data.maxPage === 10,
      inst.data.links.length)

    items = [
      { title: '第1页B', desc: '摘要B', account: '号B', date: '2020-01-02', cover: '', url: 'https://weixin.sogou.com/link?url=BBB', host: 'weixin.sogou.com' },
      { title: '第2页C', desc: '摘要C', account: '号C', date: '2020-01-03', cover: '', url: 'https://weixin.sogou.com/link?url=CCC', host: 'weixin.sogou.com' },
    ]
    nextNo = 2
    await spec.nextPage.call(inst)
    ok('L5 「下一页」优先用页面自带的真实链接，不瞎猜参数',
      loaded.length === 2 && /[?&]page=2&ie=utf8/.test(loaded[1]) && inst.data.page === 2, loaded)
    await spec.scanLinks.call(inst)
    ok('L6 跨页累积：同 url / 同标题被去重，只新增 1 条，累计 3 条',
      inst.data.links.length === 3 && inst.data.links[2].title === '第2页C',
      inst.data.links.map((x) => x.title))

    const first = makeInst({ keyword: '花卉', page: 1, maxPage: 10, links: [], pendingScan: false }, wv)
    const n0 = loaded.length
    await spec.prevPage.call(first)
    ok('L7 第 1 页点「上一页」只提示、不加载任何 URL',
      loaded.length === n0 && /已经是第 1 页/.test(first.notices.join(' ')))
    const end = makeInst({ keyword: '花卉', page: 2, maxPage: 2, links: [], pendingScan: false }, wv)
    await spec.nextPage.call(end)
    ok('L8 到最后一页只提示、不越界加载第 3 页',
      loaded.length === n0 && /最后一页/.test(end.notices.join(' ')))
    inst.toggleWeb()
    ok('L9 「显示内嵌页」真改 webHidden 并强制退出展开态',
      inst.data.webHidden === false && inst.data.frameLarge === false)
    inst.clearLinks()
    ok('L10 「清空列表」真清空且给出如实提示',
      inst.data.links.length === 0 && /列表已清空/.test(inst.data.pagingNote))
    ok('L11 搜索与翻页都注册了 1.2s 兜底扫描（dom-ready 不触发时也不会卡死）',
      timers.filter((t) => t.ms === 1200).length >= 2, timers.map((t) => t.ms))
  }
  {
    const hctx = Object.assign({}, spec, {
      data: Object.assign({}, spec.data, {
        isElectron: true, webHidden: true, frameLarge: false, page: 2, maxPage: 10,
        pagingNote: '找到约18,324条结果',
      }),
    })
    const hTree = spec.render(hctx)
    const hNodes = [], hTexts = []
    ;(function walk(n) {
      if (n === null || n === undefined || typeof n === 'boolean') return
      if (Array.isArray(n)) { n.forEach(walk); return }
      if (typeof n === 'string' || typeof n === 'number') { hTexts.push(String(n)); return }
      if (typeof n === 'object' && (n.props || n.type)) {
        hNodes.push(n)
        if (n.children) n.children.forEach(walk)
        if (n.props && n.props.children !== undefined) walk(n.props.children)
      }
    })(hTree)
    const cls = (c) => hNodes.filter((n) => typeof n.props.className === 'string' && n.props.className.split(' ').indexOf(c) >= 0)
    ok('L12 默认渲染隐藏态 frame，且「显示内嵌页」按钮真绑 toggleWeb',
      cls('wxf-frame').length === 1 && cls('is-hidden').length === 1 && cls('is-expanded').length === 0 &&
      hNodes.filter((n) => n.props.onClick === hctx.toggleWeb).length === 1 &&
      hTexts.indexOf('显示内嵌页') >= 0)
    ok('L13 翻页条三个动作真绑方法，页码与状态可见',
      cls('wxf-pager').length === 1 &&
      hNodes.filter((n) => n.props.onClick === hctx.prevPage).length === 1 &&
      hNodes.filter((n) => n.props.onClick === hctx.nextPage).length === 1 &&
      hNodes.filter((n) => n.props.onClick === hctx.clearLinks).length === 1 &&
      hTexts.indexOf('下一页 →') >= 0 && hTexts.indexOf('2') >= 0)
    // 第七轮：长说明收进「使用说明」弹窗，默认渲染树不再铺大段介绍；
    // 能力边界文案仍在源码与弹窗里（N 段真跑弹窗态验证），不能只删不搬。
    ok('L14 隐藏说明改由「使用说明」弹窗承载：默认页面不再铺介绍，源码仍如实写明「隐藏不等于删除」',
      hTexts.join(' ').indexOf('隐藏不等于删除') < 0 &&
      hTexts.join(' ').indexOf('内嵌页默认隐藏但在后台保持加载') < 0 &&
      /隐藏不等于删除/.test(pageRaw) &&
      hNodes.filter((n) => n.props.onClick === hctx.openHelp).length === 1 &&
      hTexts.indexOf('使用说明') >= 0)
  }
  {
    const emptyWv = {
      setZoomFactor() {}, loadURL() {}, getURL: () => WX_HOME,
      executeJavaScript: async () => '[]',
    }
    const e = makeInst({ keyword: '花卉', links: [], page: 1, maxPage: 10, pendingScan: true, scanTries: 0 }, emptyWv)
    await spec.scanLinks.call(e)
    ok('L15 首次空结果保留 pendingScan 并只记 1 次重试，不误判「搜狗没有文章」',
      e.data.pendingScan === true && e.data.scanTries === 1 &&
      /自动重试/.test(e.notices.join(' ')), e.data.scanTries)
    // 2026-11 搜狗入口改版：重试耗尽后新格式会回退旧格式一次（legacyTried=false）。
    // retryOrFinish 在 scanTries<=2 时返回 true；L15 后 scanTries=1，再 2 次到 3 → 触发回退。
    await spec.scanLinks.call(e)  // scanTries=2，仍重试
    await spec.scanLinks.call(e)  // scanTries=3，retryOrFinish 返回 false → 回退
    ok('L15b 新入口重试耗尽自动回退旧结果页一次（legacyTried 置位 + 重新 pending）',
      e.data.legacyTried === true && e.data.pendingScan === true, e.data)
    // 回退后把空结果继续扫完：验证重试仍有上限、不无限刷（再走一轮 3 次到收尾）。
    await spec.scanLinks.call(e)
    await spec.scanLinks.call(e)
    await spec.scanLinks.call(e)
    ok('L16 重试有上限，回退后仍收尾清标志，不无限刷页面',
      e.data.pendingScan === false && e.data.scanTries === 0, e.data)
  }

  // ───────────────────────────────────────────────────────────────────────
  // 第七轮（2026-11-07）：公众号「搜索公众号 / 手动添加」能力还不具备，
  // 用户要求先隐藏入口、等能实现时再放开。要钉死的是：
  //   ① 隐藏的是**渲染树里的按钮**，不是删代码 / 删路由 / 删方法；
  //   ② 开关只有一处，关掉后页面如实说明「暂未开放」，不再引导点不存在的按钮；
  //   ③ 把开关置 true 做变异测试，两个按钮必须原样回来 —— 防止「假隐藏」。
  // 判据：ts.transpileModule → vm 真跑三个真实页面渲染树，不靠正则看源码了事。
  // ───────────────────────────────────────────────────────────────────────
  section('M. 公众号两个不可用入口「隐藏但不删」（vm 真跑渲染树 + 开关变异测试）')
  const SHARED_P = path.join(DESK, 'src', 'pages', 'subscribe', 'shared.tsx')
  const sharedRaw = read(SHARED_P)
  const wechatRaw = read(WECHAT_P)
  const addRaw = read(SEARCH_P)
  const routesRaw = read(ROUTE_P)
  const noticeMatch = sharedRaw.match(/export const MP_ADD_NOTICE = '([^']*)'/)
  const noticeText = noticeMatch ? noticeMatch[1] : ''
  const hM = (type, props, ...children) => ({ type, props: props || {}, children })

  function collect(tree) {
    const ns = [], tx = []
    ;(function walk(n) {
      if (n === null || n === undefined || typeof n === 'boolean') return
      if (Array.isArray(n)) { n.forEach(walk); return }
      if (typeof n === 'string' || typeof n === 'number') { tx.push(String(n)); return }
      if (typeof n === 'object' && (n.props || n.type)) {
        ns.push(n)
        if (n.children) n.children.forEach(walk)
        if (n.props && n.props.children !== undefined) walk(n.props.children)
      }
    })(tree)
    return { nodes: ns, texts: tx }
  }

  function compilePage(src, filename, enabled) {
    const jsOut = ts.transpileModule(src, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
    }).outputText
    const sharedStub = {
      SubNav: () => null, MP_ADD_ENABLED: enabled, MP_ADD_NOTICE: noticeText,
      loadTargetOptions: async () => ({ groups: [], channels: [] }),
      targetFromQuery: () => ({ pushTargetType: 'group', pushTargetId: 'G1', label: '' }),
      setLastTarget: () => {}, targetLabelOf: () => '群 测试群', go: () => {},
      agoText: () => '刚刚', fmtTime: () => '—',
    }
    const sb = {
      exports: {}, module: { exports: {} }, console,
      require: (name) => {
        if (name === 'react') return { createElement: hM, Fragment: 'fragment', default: { createElement: hM } }
        if (name === '@/components/Icon') return { Ico: () => null }
        if (name === '@/components/BriefNote') return { __esModule: true, default: 'BriefNote' }
        if (name === '@/wx/page-runtime') return { Page: (s) => s }
        if (name === '@/wx') return { wx: { showModal: async () => ({ confirm: true }), setClipboardData: () => {} } }
        if (name === '@/lib/api') return { call: async () => ({ ok: true, data: {} }), callAuto: async () => ({ ok: true, data: {} }) }
        if (name === './shared') return sharedStub
        if (/\.css$/.test(name)) return {}
        throw new Error('未打桩的模块: ' + name)
      },
      setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp,
    }
    vm.runInNewContext(jsOut, sb, { filename })
    return Object.assign({}, sb.module.exports, sb.exports)
  }

  function renderWechat(enabled) {
    const ex = compilePage(wechatRaw, 'SubscribeWechat.page.tsx', enabled)
    const sp = ex.SubscribeWechatPage
    const c = Object.assign({}, sp, {
      data: Object.assign({}, sp.data, {
        tType: 'group', tId: 'G1', groups: [{ id: 'G1', name: '测试群' }], channels: [],
        list: [], cfg: { baseUrl: '', hasToken: false, enabled: true }, msg: '', loading: false,
      }),
    })
    return Object.assign({ spec: sp, ctx: c }, collect(sp.render(c)))
  }
  const btnOf = (r, fn) => r.nodes.filter((n) => n.type === 'button' && n.props.onClick === r.ctx[fn])

  ok('M0 提取自证：shared 开关文案非空、开关定义唯一，两个页面都引用同一开关',
    sharedRaw.length > 200 && noticeText.length > 30 &&
    /export const MP_ADD_ENABLED = false/.test(sharedRaw) &&
    (sharedRaw.match(/MP_ADD_ENABLED\s*=/g) || []).length === 1 &&
    /MP_ADD_ENABLED, MP_ADD_NOTICE/.test(wechatRaw) && /MP_ADD_ENABLED, MP_ADD_NOTICE/.test(addRaw))

  const off = renderWechat(false)
  const on = renderWechat(true)
  ok('M1 开关关闭：渲染树里没有 openAdd / openSearch 两个按钮（真渲染，不是隐藏文本）',
    btnOf(off, 'openAdd').length === 0 && btnOf(off, 'openSearch').length === 0 &&
    off.nodes.filter((n) => n.type === 'button' && n.props.disabled === false &&
      (String(n.children[0] || '') === '手动添加' || String(n.children[0] || '') === '搜索公众号')).length === 0,
    off.nodes.filter((n) => n.type === 'button').map((n) => String(n.children[0] || '')).join('|'))
  ok('M2 变异测试：开关置 true 两个按钮原样回来且仍绑真实方法 ⇒ 代码没删、日后可恢复',
    btnOf(on, 'openAdd').length === 1 && btnOf(on, 'openSearch').length === 1 &&
    on.texts.indexOf('手动添加') >= 0 && on.texts.indexOf('搜索公众号') >= 0 &&
    on.texts.indexOf(noticeText) < 0 && off.texts.indexOf(noticeText) >= 0,
    on.texts.join('|').slice(0, 200))
  ok('M3 其它功能不丢：搜文章 / 时间设置 / 推送历史 / 刷新按钮与两个跳转方法都保留',
    btnOf(off, 'openFind').length === 1 && btnOf(off, 'openTime').length === 1 &&
    btnOf(off, 'openHistory').length === 1 && btnOf(off, 'loadAll').length === 1 &&
    typeof off.spec.openAdd === 'function' && typeof off.spec.openSearch === 'function')
  ok('M4 隐藏的是入口：两个子页路由仍注册、两个 Page spec 仍导出、跳转方法定义仍在',
    /registerRoute\('\/subscribe\/wechat\/search'/.test(routesRaw) &&
    /registerRoute\('\/subscribe\/wechat\/add'/.test(routesRaw) &&
    /export const SubscribeWechatSearchPage/.test(addRaw) &&
    /export const SubscribeWechatAddPage/.test(addRaw) &&
    /openAdd\(\)/.test(wechatRaw) && /openSearch\(\)/.test(wechatRaw))
  ok('M5 关闭态如实说明「暂未开放」，页头/空态/文章源说明不再引导点已隐藏的按钮',
    off.texts.join(' ').indexOf('暂未开放') >= 0 &&
    off.texts.join(' ').indexOf(noticeText) >= 0 &&
    wechatRaw.indexOf('点「手动添加」或「搜索公众号」开始') < 0 &&
    wechatRaw.indexOf('没有自建服务也能用：手动添加时') < 0 &&
    wechatRaw.indexOf('先选一个目标，才能添加/管理') < 0 &&
    addRaw.indexOf('长期订阅去「手动添加」填公众号名称') < 0)
  {
    function renderAddPages(enabled) {
      const ex = compilePage(addRaw, 'SubscribeWechatAdd.page.tsx', enabled)
      const out = {}
      for (const key of ['SubscribeWechatSearchPage', 'SubscribeWechatAddPage']) {
        const sp = ex[key]
        const c = Object.assign({}, sp, { data: Object.assign({}, sp.data, { msg: '', results: [] }) })
        out[key] = collect(sp.render(c)).texts
      }
      return out
    }
    const pOff = renderAddPages(false)
    const pOn = renderAddPages(true)
    const hasText = (arr, s) => arr.some((t) => t.indexOf(s) >= 0)
    ok('M6 两个子页真跑渲染树：关闭态都显示暂未开放提示条，开启态不显示（不留半成品误导）',
      pOff.SubscribeWechatSearchPage.indexOf(noticeText) >= 0 &&
      pOff.SubscribeWechatAddPage.indexOf(noticeText) >= 0 &&
      pOn.SubscribeWechatSearchPage.indexOf(noticeText) < 0 &&
      pOn.SubscribeWechatAddPage.indexOf(noticeText) < 0 &&
      hasText(pOff.SubscribeWechatSearchPage, '搜文章 · 解析 · 发送'),
      JSON.stringify({
        offSearch: pOff.SubscribeWechatSearchPage.slice(0, 8),
        offAdd: pOff.SubscribeWechatAddPage.slice(0, 8),
      }))
  }
  ok('M7 开关判定自证：把 false 改成 true，当前「已关闭」判据会翻转（不是恒真断言）',
    /export const MP_ADD_ENABLED = false/.test(sharedRaw) &&
    !/export const MP_ADD_ENABLED = false/.test(sharedRaw.replace('MP_ADD_ENABLED = false', 'MP_ADD_ENABLED = true')))

  // ───────────────────────────────────────────────────────────────────────
  // 第八轮（2026-11-07）：用户实拍两处大段介绍「占页面太多」，要求做成一个按钮，
  // 点击跳窗显示使用方法 / 介绍。要钉死的是：
  //   ① 长说明真的从默认渲染树里消失（不是 CSS 藏起来继续占位）；
  //   ② 说明没有丢，点「使用说明」弹出的 modal 里逐条都在；
  //   ③ 开 / 关方法真跑，遮罩 / 关闭 / 知道了 都能关，点内容本身不误关；
  //   ④ 必要状态（当前链接 / 页码 / 列表 / 目标 / 按钮）一条不丢。
  // 判据：复用 I 段 vm 真跑拿到的真实 Page spec，两次渲染树对比。
  // ───────────────────────────────────────────────────────────────────────
  section('N. 长说明收进「使用说明」弹窗（vm 真跑两次渲染树 + 开关方法）')
  function renderFind(patch) {
    const c = Object.assign({}, spec, { data: Object.assign({}, spec.data, { isElectron: true }, patch || {}) })
    return Object.assign({ ctx: c }, collect(spec.render(c)))
  }
  const rOff = renderFind({})
  const rOn = renderFind({ helpOpen: true, webStatus: '页面框架已就绪' })
  const offText = rOff.texts.join(' '), onText = rOn.texts.join(' ')
  const HELP_KEYS = [
    '隐藏不等于删除', '内嵌页默认隐藏但在后台保持加载', '站外链接会被拦截并提示',
    '留在软件内', '发送时按当前激活机器人的凭据下发', '搜狗微信搜索自 2021 年起逐步下线',
    'MOCK 模式一律判失败', '不编内容', '不需要「自建文章服务」', 'mp.weixin.qq.com 原文',
  ]
  ok('N0 默认态真渲染：十段长介绍不再铺在页面上，且没有偷偷渲染弹窗',
    HELP_KEYS.every((k) => offText.indexOf(k) < 0) &&
    rOff.nodes.filter((n) => n.props.className === 'modal-mask').length === 0 &&
    rOff.ctx.data.helpOpen === false,
    HELP_KEYS.filter((k) => offText.indexOf(k) >= 0).join('|'))
  ok('N1 「使用说明」按钮真实渲染且绑 openHelp（不是装饰文字）',
    rOff.nodes.filter((n) => n.type === 'button' && n.props.onClick === rOff.ctx.openHelp).length === 1 &&
    rOff.texts.indexOf('使用说明') >= 0)
  ok('N2 收起说明不丢状态：当前链接 / 页码 / 列表标题 / 发送目标 / 操作按钮都还在',
    rOff.texts.indexOf(WX_HOME) >= 0 && offText.indexOf('已获取文章') >= 0 &&
    offText.indexOf('发送目标') >= 0 && /第\s*1\s*\/\s*10\s*页/.test(offText) &&
    rOff.texts.indexOf('搜文章') >= 0 && rOff.texts.indexOf('解析并发送') >= 0 &&
    rOff.texts.indexOf('读取本页文章链接') >= 0,
    JSON.stringify(rOff.texts.slice(0, 45)))
  {
    const hi = makeInst({}, null)
    spec.openHelp.call(hi)
    const opened = hi.data.helpOpen === true
    spec.closeHelp.call(hi)
    ok('N3 openHelp / closeHelp 真跑：一次开、一次关，状态同步可见',
      opened && hi.data.helpOpen === false, hi.data)
  }
  ok('N4 变异测试：helpOpen=true 真弹出 modal，且十段说明逐条都在弹窗里',
    rOn.nodes.filter((n) => n.props.className === 'modal-mask').length === 1 &&
    rOn.nodes.filter((n) => typeof n.props.className === 'string' &&
      n.props.className.split(' ').indexOf('wxf-help') >= 0).length === 1 &&
    HELP_KEYS.every((k) => onText.indexOf(k) >= 0),
    HELP_KEYS.filter((k) => onText.indexOf(k) < 0).join('|'))
  ok('N5 弹窗四个小节都在，关闭入口有三个且都绑 closeHelp',
    ['1 · 三步完成', '2 · 为什么看不到内嵌浏览器', '3 · 链接与白名单', '4 · 如实边界']
      .every((t) => rOn.texts.indexOf(t) >= 0) &&
    rOn.nodes.filter((n) => n.props.onClick === rOn.ctx.closeHelp).length === 3 &&
    rOn.nodes.filter((n) => typeof n.props.className === 'string' &&
      n.props.className.split(' ').indexOf('wxf-help') >= 0 &&
      n.props.onClick !== rOn.ctx.closeHelp && typeof n.props.onClick === 'function').length === 1)
  ok('N6 弹窗 CSS 走纸语变量：flex 列 + 内容区独立滚动 + 头尾固定，无硬编码色值',
    /\.wxf-help\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column[^}]*overflow:\s*hidden/.test(css) &&
    /\.wxf-help-body\s*\{[^}]*flex:\s*1 1 auto[^}]*min-height:\s*0[^}]*overflow-y:\s*auto/.test(css) &&
    /\.wxf-help-head\s*\{[^}]*flex:\s*0 0 auto/.test(css) &&
    /\.wxf-help-foot\s*\{[^}]*flex:\s*0 0 auto/.test(css) &&
    !/\.wxf-help[^{]*\{[^}]*#[0-9a-fA-F]{6}/.test(css))
  ok('N7 状态行不再重复整串 URL（信息仍由「页面链接」单独给出），弹窗默认由 d.helpOpen 控制',
    /webStatus:\s*'页面框架已就绪/.test(pageRaw) && /webStatus:\s*'正在打开…'/.test(pageRaw) &&
    /\{d\.helpOpen && \(/.test(pageRaw) && /helpOpen:\s*false/.test(pageRaw))

  section('O. 卡片的「简要内容」与失效链接的诚实提示')
  const wxRaw = read(WX_P)
  const cardMod = require(CARD_P)

  // ① 摘要必须真的进正文：此前 cardOne 只渲染「标题 + 时间」，description 被完全丢弃，
  //    群里看到的卡片因此「没有简要内容」。
  const cWx = cardMod.cardOne('wechatMp', '某公众号', {
    title: '标题甲', url: 'https://mp.weixin.qq.com/s/abc', kind: '文章', ts: 0,
    excerpt: '这是摘要文字',
  }, '')
  ok('O1 cardOne 把 excerpt 渲染进卡片正文', cWx.markdown.indexOf('这是摘要文字') > 0, cWx.markdown)
  ok('O2 摘要位置在标题之后、时间之前（阅读顺序：标题 → 摘要 → 时间）',
    cWx.markdown.indexOf('标题甲') < cWx.markdown.indexOf('这是摘要文字') &&
    cWx.markdown.indexOf('这是摘要文字') < cWx.markdown.indexOf('🕒'), cWx.markdown)
  ok('O3 纯文本降级也带上摘要（平台拒收 Markdown 时仍有简要内容）',
    cWx.plain.indexOf('这是摘要文字') > 0, cWx.plain)

  // ② cardOne 被订阅推送共用：订阅的 item 没有 excerpt ⇒ 版式必须零变化
  const cSub = cardMod.cardOne('bilibili', '某UP主', {
    title: '视频甲', url: 'https://b23.tv/x', kind: '视频', ts: 0,
  }, '')
  ok('O4 无 excerpt 时订阅卡片仍是「head + 标题 + 时间」三行（共用构造器未被误伤）',
    cSub.markdown.split('\n').length === 3 &&
    cSub.markdown.indexOf('🕒') > 0 &&
    cSub.markdown.indexOf('这是摘要文字') < 0, cSub.markdown)

  // ③ linkparser 真的把解析出来的 description 传了下去
  ok('O5 buildArticleCard 把 info.description 作为 excerpt 传入（不是只留 title）',
    /excerpt:\s*info\.description/.test(lpRaw))

  // ④ 失效链接的原因必须说准：实测搜狗签名链接过期后微信返回「参数错误」页，
  //    旧代码把它和反爬混在一起，还告诉用户「原文链接仍有效」——这是错误引导。
  const errIdx = wxRaw.indexOf('if (/参数错误/.test(head))')
  const errBlock = errIdx < 0 ? '' : wxRaw.slice(errIdx, errIdx + 460)
  ok('O6 参数错误分支存在并明确说「该链接已失效」', errBlock.indexOf('该链接已失效') >= 0, errBlock.slice(0, 120))
  ok('O7 参数错误分支给出「复制永久链接」的可操作指引',
    /永久链接/.test(errBlock) && /mp\.weixin\.qq\.com\/s\//.test(errBlock))
  ok('O8 参数错误分支**不再**声称「原文链接仍有效」（避免误导用户反复重试）',
    errBlock.length > 0 && errBlock.indexOf('仍有效') < 0, errBlock.slice(0, 160))
  ok('O9 反爬（环境异常 / 验证码）与链接失效分开处理',
    /环境异常/.test(wxRaw) && /人机验证|验证被拦截|服务器端抓取被拦截/.test(wxRaw))

  section('P. 搜狗签名链接被人机验证：用同条搜索结果元数据兜底（2026-11-16）')
  const META = {
    title: '一颗榴莲，怎样跨越亚太来到你身边？',
    description: '跨越2千公里、穿越3个国家，120小时全程冷链',
    image: 'https://img01.sogoucdn.com/v2/thumb?appid=201147&url=' +
      encodeURIComponent('https://mmbiz.qpic.cn/mmbiz_jpg/cover/0?wx_fmt=jpeg'),
    account: '果蔬研究', date: '2026-11-10',
  }
  const capFetch = async function () {
    return {
      status: 302, ok: false,
      headers: {
        get: (k) => (k === 'location'
          ? 'https://mp.weixin.qq.com/mp/wappoc_appmsgcaptcha?poc_token=FAKE' : ''),
        getSetCookie: () => [],
      },
      // 只给 302 location 这一个线索：这样「取消人机验证识别」的变异才会翻红
      text: async () => '<html><head><title></title></head><body></body></html>',
    }
  }
  {
    const a = await wx.parseWxArticle(WX_URL, { fetchImpl: capFetch })
    ok('P1 302 到人机验证页如实说明拦截，不再误报「微信未提供摘要」',
      a.ogOk === false && a.title === '' && /人机验证/.test(a.note) &&
      a.note.indexOf('未提供可用') < 0, a.note)
  }
  {
    const m = lp.normalizeMeta(META)
    ok('P2 搜狗缩略图解出原始 mmbiz 封面，且字段只取白名单',
      m.image === 'https://mmbiz.qpic.cn/mmbiz_jpg/cover/0?wx_fmt=jpeg' &&
      m.title === META.title && m.description === META.description &&
      m.siteName === '果蔬研究' && m.date === '2026-11-10', JSON.stringify(m))
    ok('P3 非 http 图片 / 超长文本被清洗，不把任意字符串当图片塞进卡片',
      lp.normalizeMeta({ image: 'javascript:alert(1)', title: 'x'.repeat(500) }).image === '' &&
      lp.normalizeMeta({ title: 'x'.repeat(500) }).title.length === 90)
    ok('P4 搜狗日期转成时间戳（卡片时间行有真值）', lp.metaTs(META.date) === 1794240000000)
  }
  {
    const fake = fakeColl()
    const collection = fake.collection
    const d = (await lp.doParse(collection, {
      url: WX_URL, groupId: '', botAppId: 'B9', meta: META,
      wxDeps: { fetchImpl: capFetch, cookie: '' },
    })).data
    ok('P5 签名链接被拦时卡片仍有标题 / 摘要 / 封面 / 公众号，且 ogOk=true',
      d.ogOk === true && d.title === META.title && d.description === META.description &&
      d.image === 'https://mmbiz.qpic.cn/mmbiz_jpg/cover/0?wx_fmt=jpeg' && d.siteName === '果蔬研究')
    ok('P6 来源如实标注「搜狗搜索结果」，不冒充微信原文抓取',
      d.wxMetaUsed === true && d.metaSource === '搜狗搜索结果' &&
      (d.metaFields || []).join('/') === '标题/摘要/封面' && /微信原文未能抓取/.test(d.ogNote))
    ok('P7 补齐的三个字段真的进了卡片正文（标题 → 摘要 → 时间，封面带尺寸）',
      d.cardMarkdown.indexOf(META.title) > 0 &&
      d.cardMarkdown.indexOf('跨越2千公里') > d.cardMarkdown.indexOf(META.title) &&
      d.cardMarkdown.indexOf('跨越2千公里') < d.cardMarkdown.indexOf('🕒') &&
      /#480px #300px/.test(d.cardMarkdown) && /果蔬研究 发布了新文章/.test(d.cardMarkdown),
      d.cardMarkdown)
    const logs = fake.store[lp.COL_LOG] || []
    ok('P8 流水真落库 url 与 botAppId（此前只记「未取到 OG」无法复现）',
      logs.length === 1 && logs[0].url === WX_URL && logs[0].botAppId === 'B9' &&
      logs[0].title === META.title && logs[0].reason === '使用搜狗结果元数据',
      JSON.stringify(logs))
  }
  {
    const { collection } = fakeColl()
    const d = (await lp.doParse(collection, {
      url: SOGOU_URL, groupId: '', meta: META,
      wxDeps: { fetchImpl: fakeFetchFactory([]), cookie: 'SNUID=AAA' },
    })).data
    ok('P9 微信原文能抓到时以原文为准，搜狗元数据绝不覆盖（也不虚标来源）',
      d.title === '祝桥记忆：老街的春天' && d.siteName === '航空祝桥' &&
      d.wxMetaUsed === false && d.metaSource === '')
  }
  {
    const sent = []
    const origCache = require.cache[QQ_P]
    const oldResolve = wx.resolveSogouLink, oldParse = wx.parseWxArticle
    require.cache[QQ_P] = {
      id: QQ_P, filename: QQ_P, loaded: true,
      exports: {
        async sendGroupMessage(target, body) {
          sent.push(body); return { ok: true, configured: true, data: { message_id: 'MIDP' } }
        },
      },
    }
    wx.resolveSogouLink = async () => ({ url: WX_URL, note: '' })
    wx.parseWxArticle = async () => ({
      ogOk: false, note: '微信对临时签名链接要求人机验证', title: '', description: '', image: '',
      siteName: '', author: '', ts: 0, url: WX_URL,
    })
    try {
      const hs = {}
      lp.regAll((n, f) => { hs[n] = f })
      const cx = (p) => ({ user: { uid: 'u9', botAppId: 'B9' }, payload: p, coll: fakeColl().collection })
      const noMeta = await hs['linkparser/sendArticleCard'](cx({ url: WX_URL, targetType: 'group', groupId: 'G9' }))
      ok('P10 什么都没有时 fail-closed：不推「（无标题）」空卡，也不发消息',
        noMeta.ok === false && noMeta.code === 422 && /人机验证/.test(noMeta.message) && sent.length === 0)
      const withMeta = await hs['linkparser/sendArticleCard'](cx({
        url: WX_URL, targetType: 'group', groupId: 'G9', meta: META,
        markdown: 'FAKE_SHOULD_NOT_APPEAR',
      }))
      ok('P11 带搜狗元数据时真发一次，标题 / 摘要 / 封面进卡片，前端假 markdown 仍不采信',
        withMeta.ok === true && sent.length === 1 &&
        /一颗榴莲/.test(sent[0].markdown) && /跨越2千公里/.test(sent[0].markdown) &&
        /mmbiz\.qpic\.cn/.test(sent[0].markdown) && withMeta.data.mode === 'card' &&
        JSON.stringify(sent[0]).indexOf('FAKE_SHOULD_NOT_APPEAR') < 0)
      ok('P12 返回结果标注元数据来源', withMeta.data.article.metaSource === '搜狗搜索结果')
    } finally {
      wx.resolveSogouLink = oldResolve
      wx.parseWxArticle = oldParse
      if (origCache) require.cache[QQ_P] = origCache
      else delete require.cache[QQ_P]
    }
  }
  {
    // 页面方法真跑：metaOfUrl 必须按 url 命中同条结果，且只透出白名单字段
    const i = pageRaw.indexOf('function metaOfUrl(')
    let fnSrc = ''
    if (i >= 0) {
      const b = pageRaw.indexOf('{', i)
      let depth = 0
      for (let k = b; k < pageRaw.length; k++) {
        if (pageRaw[k] === '{') depth++
        else if (pageRaw[k] === '}') { depth--; if (!depth) { fnSrc = pageRaw.slice(i, k + 1); break } }
      }
    }
    let fn = null
    try {
      fnSrc = fnSrc.replace(/:\s*any\[\]/g, '').replace(/:\s*string/g, '').replace(/:\s*any/g, '')
      fn = new Function(fnSrc + '\nreturn metaOfUrl')()
    } catch (e) { fn = null }
    const links = [{ url: WX_URL, title: '甲', desc: '摘要甲', cover: 'https://img/a.jpg', account: '号甲', date: '2026-11-10', secret: 'x' }]
    const m = fn ? fn(links, WX_URL) : null
    ok('P13 metaOfUrl vm 真跑：按 url 命中并只带白名单字段',
      !!m && m.title === '甲' && m.description === '摘要甲' && m.image === 'https://img/a.jpg' &&
      m.siteName === '号甲' && m.date === '2026-11-10' && m.secret === undefined)
    ok('P14 没命中列表（手贴永久链接）时返回 null，不伪造元数据', fn && fn(links, 'https://other/x') === null)
    const metaCalls = (pageRaw.match(/meta:\s*metaOfUrl\(this\.data\.links, url\)/g) || []).length
    ok('P15 解析与解析并发送两条链路都把 meta 交给服务端', metaCalls >= 2, pageRaw.match(/meta:\s*metaOfUrl[^\n]*/g))
    ok('P16 前端提示语如实写明是搜狗结果兜底', /微信原文被人机验证拦住/.test(pageRaw) && /来源已标注/.test(pageRaw))
  }

  section('Q. 子频道三连败：50056 / 304057 / 304003 的修复（2026-11-16）')
  {
    const realQq = require(QQ_P)
    const realFetch = global.fetch
    const captured = []
    let mode = 'ok'
    let embedBody = null
    global.fetch = async function (url, init) {
      if (String(url).indexOf('getAppAccessToken') >= 0) {
        return { status: 200, json: async () => ({ access_token: 'tk_q', expires_in: 7200 }) }
      }
      captured.push({ url: String(url), body: JSON.parse((init && init.body) || '{}') })
      if (captured.length === 1 && mode === '50056') {
        return { status: 400, ok: false, json: async () => ({ code: 50056, message: '不允许发送原生 markdown' }) }
      }
      return { status: 200, ok: true, json: async () => ({ id: 'MSG_Q' }) }
    }
    try {
      await realQq.withBotCredential({ appId: 'app_q', secret: 'sec_q' }, async () => {
        await realQq.sendChannelMessage('CQ', {
          embed: { title: '标题', description: '摘要', thumbnail: { url: 'https://mmbiz.qpic.cn/a.jpg' } },
          content: '标题\n摘要', keyboard: { content: { rows: [] } },
        })
        embedBody = captured[0] && captured[0].body
        captured.length = 0
        mode = '50056'
        await realQq.sendChannelMessage('CQ', {
          markdown: '**标题**\n摘要', content: '', keyboard: { content: { rows: [] } },
        })
      })
    } finally { global.fetch = realFetch }
    ok('Q1 频道 Embed 走官方字段：无 msg_type / keyboard / markdown，标题描述缩略图齐全',
      !!embedBody && !!embedBody.embed && embedBody.embed.title === '标题' &&
      embedBody.embed.description === '摘要' && embedBody.embed.thumbnail.url === 'https://mmbiz.qpic.cn/a.jpg' &&
      embedBody.content === '标题\n摘要' && embedBody.keyboard === undefined &&
      embedBody.markdown === undefined && embedBody.msg_type === undefined,
      JSON.stringify(embedBody))
    const mdBody = captured[0] && captured[0].body
    const plainBody = captured[1] && captured[1].body
    ok('Q2 频道 markdown 被 50056 拒后自动改发纯文本（被拒那次未下发，只成功一次）',
      captured.length === 2 && !!mdBody.markdown && !!plainBody &&
      plainBody.content === '标题\n摘要' && plainBody.markdown === undefined &&
      plainBody.keyboard === undefined, JSON.stringify(captured.map((x) => x.body)))
  }
  {
    const cc = lp.channelCardOf({
      title: 'mp.weixin.qq.com/s/xxx 标题', description: 'mp.weixin.qq.com 摘要',
      image: 'https://mp.weixin.qq.com/s/xxx', metaSource: '搜狗搜索结果',
    })
    ok('Q3 频道卡片把敏感域名洗掉、原文域名不当封面，并标注搜狗来源',
      JSON.stringify(cc).indexOf('mp.weixin.qq.com') < 0 && cc.embed.title.indexOf('[微信原文]') >= 0 &&
      cc.embed.thumbnail === undefined && /搜狗结果/.test(cc.embed.prompt), JSON.stringify(cc))
  }
  {
    const sent = []
    const origCache = require.cache[QQ_P]
    const oldResolve = wx.resolveSogouLink, oldParse = wx.parseWxArticle
    let rejectFirst = false, n = 0
    const fake = {
      async sendChannelMessage(t, b) {
        sent.push({ kind: 'channel', t, b }); n++
        if (rejectFirst && n === 1) return { ok: false, error: '304003 请求参数不允许包含url mp.weixin.qq.com' }
        return { ok: true, configured: true, data: { message_id: 'CH_Q' } }
      },
      async sendGroupMessage(t, b) {
        sent.push({ kind: 'group', t, b }); return { ok: true, configured: true, data: { message_id: 'GR_Q' } }
      },
    }
    require.cache[QQ_P] = { id: QQ_P, filename: QQ_P, loaded: true, exports: fake }
    wx.resolveSogouLink = async () => ({ url: WX_URL, note: '' })
    wx.parseWxArticle = async () => ({
      ogOk: false, note: '微信对临时签名链接要求人机验证', title: '', description: '', image: '',
      siteName: '', author: '', ts: 0, url: WX_URL,
    })
    try {
      const hs = {}
      lp.regAll((name, fn) => { hs[name] = fn })
      const cx = (p) => ({ user: { uid: 'u9', botAppId: 'B9' }, payload: p, coll: fakeColl().collection })
      const channelPayload = { url: WX_URL, targetType: 'channel', channelId: 'C1', meta: META }
      sent.length = 0; n = 0; rejectFirst = false
      const one = await hs['linkparser/sendArticleCard'](cx(channelPayload))
      ok('Q4 频道首试就是 Embed 图文卡：标题/摘要/封面齐全、embed/content 无 mp 链接、无键盘/无 markdown；原文仅作独立 link 字段供论坛帖子',
        one.ok === true && one.data.mode === 'embed' && sent.length === 1 &&
        sent[0].kind === 'channel' && !!sent[0].b.embed &&
        sent[0].b.embed.title === META.title && sent[0].b.embed.description === META.description &&
        /mmbiz\.qpic\.cn/.test(sent[0].b.embed.thumbnail.url) &&
        JSON.stringify(sent[0].b.embed).indexOf('mp.weixin.qq.com') < 0 &&
        String(sent[0].b.content || '').indexOf('mp.weixin.qq.com') < 0 &&
        sent[0].b.link === WX_URL &&
        sent[0].b.keyboard === undefined && sent[0].b.markdown === undefined,
        JSON.stringify(sent[0]))
      ok('Q5 回执如实说明链接需报备、keyboard=false（不再冒称有按钮）',
        one.data.keyboard === false && /链接需先在机器人管理端报备/.test(one.data.note))
      sent.length = 0; n = 0; rejectFirst = true
      const two = await hs['linkparser/sendArticleCard'](cx(channelPayload))
      ok('Q6 频道拒收封面后退到无图 Embed，embed/content 仍不带 mp 链接、原文只在独立 link 字段（不走到 keyboard 那一步）',
        two.ok === true && two.data.mode === 'embed-no-cover' && sent.length === 2 &&
        sent[0].b.embed.thumbnail && !sent[1].b.embed.thumbnail &&
        JSON.stringify(sent[1].b.embed).indexOf('mp.weixin.qq.com') < 0 &&
        String(sent[1].b.content || '').indexOf('mp.weixin.qq.com') < 0 &&
        sent[1].b.link === WX_URL)
      sent.length = 0; n = 0; rejectFirst = false
      const grp = await hs['linkparser/sendArticleCard'](cx({
        url: WX_URL, targetType: 'group', groupId: 'G1', meta: META,
      }))
      ok('Q7 群链路零改动：仍是 Markdown 图文卡 + keyboard + 原文链接',
        grp.ok === true && grp.data.mode === 'card' && sent.length === 1 &&
        sent[0].kind === 'group' && !!sent[0].b.markdown && !!sent[0].b.keyboard &&
        /mp\.weixin\.qq\.com/.test(sent[0].b.keyboard.content.rows[0].buttons[0].action.data))
    } finally {
      wx.resolveSogouLink = oldResolve
      wx.parseWxArticle = oldParse
      if (origCache) require.cache[QQ_P] = origCache
      else delete require.cache[QQ_P]
    }
  }

  section('R. 频道 304023「审核中」被误判为失败并重复提交（2026-11-16 12:08）')
  {
    const vm = require('vm')
    const qqRaw = read(QQ_P)
    const META_R = {
      title: '审核态测试标题', description: '审核态测试摘要',
      image: 'https://mmbiz.qpic.cn/mmbiz_jpg/r/0?wx_fmt=jpeg',
      siteName: '测试公众号', date: '2026-11-16',
    }
    function fnSource(src, name) {
      const i = src.indexOf('function ' + name + '(')
      if (i < 0) return ''
      // 必须把 async 一起截进来：丢掉它 vm 真跑会报「await is only valid in async functions」而假绿。
      const am = /async\s+$/.exec(src.slice(0, i))
      const start = am ? i - am[0].length : i
      const b = src.indexOf('{', i)
      let d = 0
      for (let k = b; k < src.length; k++) {
        if (src[k] === '{') d++
        else if (src[k] === '}') { d--; if (!d) return src.slice(start, k + 1) }
      }
      return ''
    }
    // 304023 只是「平台收下了，排队等人工审核」，不是已送达：判据必须连 delivered:false 一起钉住，
    // 否则实现可以退化成「有 audit 就算成功」，用户又会被一句已提交糊住（线上实测：频道里永远没有）。
    ok('R1 304023 分支提取官方 message_audit.audit_id、保留 audit，并如实标 delivered:false',
      /String\(code\) === '304023'/.test(qqRaw) &&
      /message_audit\s*&&\s*j\.data\.message_audit\.audit_id/.test(qqRaw) &&
      /audit:\s*true,\s*auditPending:\s*true,\s*delivered:\s*false,\s*auditId:\s*auditId/.test(qqRaw))

    // vm 真跑 postMessageJson：审核响应必须正常返回，不能被当成 HTTP 失败抛出
    let pr = null
    try {
      const pm = new Function('apiFetch', 'getAppToken', 'currentCred', 'console', 'hintOf', 'JSON', 'String',
        fnSource(qqRaw, 'postMessageJson') + '\nreturn postMessageJson')(
        async () => ({
          ok: false, status: 400,
          json: async () => ({
            code: 304023, message: 'push message is waiting for audit now',
            data: { message_audit: { audit_id: 'AUDIT_R2' } },
          }),
        }),
        async () => 'tk_r', () => ({ appId: 'app_r' }),
        { log: () => {}, error: () => {} }, () => '', JSON, String)
      pr = await pm('/channels/CR/messages', { content: 'x' })
    } catch (e) { pr = { error: String((e && e.message) || e) } }
    ok('R2 postMessageJson vm 真跑审核响应：audit=true、auditId 真值、不是抛错',
      !!pr && pr.audit === true && pr.auditId === 'AUDIT_R2' && pr.message_id === '' && !pr.error,
      JSON.stringify(pr))

    // 真跑 qqClient：审计单号作为追踪 id 透出，不能留空让上层判失败
    {
      const realQq = require(QQ_P)
      const realFetch = global.fetch
      const captured = []
      global.fetch = async function (url, init) {
        if (String(url).indexOf('getAppAccessToken') >= 0) {
          return { status: 200, json: async () => ({ access_token: 'tk_r', expires_in: 7200 }) }
        }
        captured.push({ url: String(url), body: JSON.parse((init && init.body) || '{}') })
        return {
          status: 400, ok: false,
          json: async () => ({
            code: 304023, message: 'push message is waiting for audit now',
            data: { message_audit: { audit_id: 'AUDIT_R3' } },
          }),
        }
      }
      let r3 = null
      try {
        r3 = await realQq.withBotCredential({ appId: 'app_r', secret: 'sec_r' }, async () =>
          await realQq.sendChannelMessage('CR', { embed: { title: 't', description: 'd' }, content: 'c' }))
      } finally { global.fetch = realFetch }
      ok('R3 sendChannelMessage 真跑审核态：真实审计单号填充追踪 id，audit 标志保留',
        !!r3 && r3.ok === true && r3.data.message_id === 'AUDIT_R3' &&
        r3.data.audit === true && r3.data.auditId === 'AUDIT_R3' && captured.length === 1,
        JSON.stringify(r3))
    }

    // 真跑 sendArticleCard：审核中必须一次成功，不再三层降级重复提交
    {
      const sent = []
      const origCache = require.cache[QQ_P]
      const oldResolve = wx.resolveSogouLink, oldParse = wx.parseWxArticle
      const fake = {
        async sendChannelMessage(t, b) {
          sent.push({ t, b })
          // 模拟官方 304023 经 qqClient 透传后的形态：message_id 空、auditId 真
          return { ok: true, configured: true, data: { message_id: '', audit: true, auditId: 'AUDIT_R4' } }
        },
        async sendGroupMessage(t, b) {
          sent.push({ t, b }); return { ok: true, configured: true, data: { message_id: 'GR_R4' } }
        },
      }
      require.cache[QQ_P] = { id: QQ_P, filename: QQ_P, loaded: true, exports: fake }
      wx.resolveSogouLink = async () => ({ url: WX_URL, note: '' })
      wx.parseWxArticle = async () => ({
        ogOk: false, note: '微信对临时签名链接要求人机验证', title: '', description: '', image: '',
        siteName: '', author: '', ts: 0, url: WX_URL,
      })
      try {
        const hs = {}
        lp.regAll((name, fn) => { hs[name] = fn })
        const r4 = await hs['linkparser/sendArticleCard']({
          user: { uid: 'u9', botAppId: 'B9' },
          payload: { url: WX_URL, targetType: 'channel', channelId: 'CR', meta: META_R },
          coll: fakeColl().collection,
        })
        // 🚨 2026-11-16 13:30 修正判据：304023 只代表「平台收下了、排队等人工审核」，
        //    官方码表写明 PUSH_MSG_ASYNC_OK 且「等待人工审核」⇒ 必须 delivered:false。
        //    旧判据把审核中当发送成功，用户看到已提交却永远等不到消息（线上实测）。
        ok('R4 审核中只提交一次且如实标未送达（delivered:false，不再 embed→无图→文本重复发）',
          r4.ok === true && sent.length === 1 && r4.data.mode === 'embed' &&
          r4.data.audit === true && r4.data.delivered === false &&
          r4.data.auditId === 'AUDIT_R4' && r4.data.msgId === 'AUDIT_R4' &&
          /未送达/.test(r4.message) && /人工审核/.test(r4.message) &&
          /304023/.test(r4.data.note) && /人工审核/.test(r4.data.note),
          JSON.stringify({ ok: r4.ok, mode: r4.data && r4.data.mode, sent: sent.length, note: r4.data && r4.data.note }))
        ok('R5 审核回执仍保留标题/摘要/封面 Embed，不因审核态丢卡片',
          sent.length === 1 && !!sent[0].b.embed &&
          sent[0].b.embed.title === META_R.title && sent[0].b.embed.description === META_R.description &&
          /mmbiz\.qpic\.cn/.test(sent[0].b.embed.thumbnail.url))
      } finally {
        wx.resolveSogouLink = oldResolve
        wx.parseWxArticle = oldParse
        if (origCache) require.cache[QQ_P] = origCache
        else delete require.cache[QQ_P]
      }
    }
    ok('R6 底层原样发送入口同样透出 audit（订阅/定时推送等调用方不会把审核中判失败）',
      /message_id:\s*r2\.message_id \|\| r2\.auditId/.test(qqRaw))
  }

  // ── Q. 搜狗微信搜索入口改版（2026-11-26 二次核实）：首页表单 /iweixin 是真源 ──
  // 根因：旧 weixin.sogou.com/weixin?type=2 实测返回空 body；猜出来的
  //       www.sogou.com/weixin/?...&sessiontime= 在干净会话里 403。
  //       微信搜索首页 <form action="https://www.sogou.com/iweixin"> 才返回真实文章。
  section('Q. 搜狗微信搜索入口 2026-11 二次核实：/iweixin 真源 + legacy 兜底')
  {
    const WS_P = path.join(SRC, 'wxSearch.js')
    const wsRaw = read(WS_P)
    const ws = require(WS_P)
    const u = new URL(ws.buildUrl('祝桥', 3, 'iweixin'))
    ok('Q1 buildUrl 真源 /iweixin：tab=weixin_vertical + s_from=result_up，无假 page/sessiontime',
      /www\.sogou\.com/.test(u.hostname) && u.pathname === '/iweixin' &&
      u.searchParams.get('tab') === 'weixin_vertical' &&
      u.searchParams.get('s_from') === 'result_up' &&
      u.searchParams.get('query') === '祝桥' &&
      !u.searchParams.has('sessiontime') && !u.searchParams.has('page'), u.href)
    const lu = new URL(ws.buildUrl('祝桥', 1, 'legacy'))
    ok('Q2 buildUrl 旧格式兜底仍在：weixin.sogou.com + type=2',
      /weixin\.sogou\.com/.test(lu.hostname) && lu.searchParams.get('type') === '2', lu.href)
    ok('Q3 strategies /iweixin 优先、历史格式兜底都在源码里',
      /variant:\s*'iweixin'/.test(wsRaw) && /variant:\s*'new'/.test(wsRaw) && /variant:\s*'legacy'/.test(wsRaw) &&
      wsRaw.indexOf("variant: 'iweixin'") < wsRaw.indexOf("variant: 'new'") &&
      wsRaw.indexOf("variant: 'new'") < wsRaw.indexOf("variant: 'legacy'") &&
      /parseIweixinResults\(html, url\)/.test(wsRaw))
    const pageRaw = read(PAGE_P)
    ok('Q4 前端 WX_SEARCH_IWEXIN 真源 + legacy 常量，不再拼 sessiontime',
      pageRaw.indexOf("WX_SEARCH_IWEXIN = 'https://www.sogou.com/iweixin?tab=weixin_vertical&query='") >= 0 &&
      pageRaw.indexOf("WX_SEARCH_LEGACY = 'https://weixin.sogou.com/weixin?type=2&query='") >= 0 &&
      !/sessiontime='\s*\+\s*Date\.now\(\)/.test(pageRaw))
    ok('Q5 新入口失败自动回退旧格式一次，且两路皆空时清掉 scanning 不卡按钮',
      /legacyTried/.test(pageRaw) && /pageUrl\(Number\(this\.data\.page[^;]*,\s*true\)/.test(pageRaw) &&
      /scanning:\s*false,\s*pendingScan:\s*false[\s\S]{0,200}新入口与旧结果页都读不到文章/.test(pageRaw))

    // ── 服务端优先（2026-11-26）：webview 的 botbuddy/Electron UA + 无 cookie 被搜狗 WAF 403，
    //     桌面端改为本机 Node 服务端搜索优先（正常 UA + SNUID/SUID cookie + 真实出口）。
    ok('Q6 桌面 doSearch 服务端优先：searchViaServer 存在且 doSearch 先调它',
      /async searchViaServer\(page: number, keepOld: boolean\)/.test(pageRaw) &&
      /if \(await this\.searchViaServer\(1, false\)\) return/.test(pageRaw) &&
      /call\('linkparser\/wxSearch'/.test(pageRaw))
    ok('Q7 服务端失败仍回退 webview（doSearch 保留 goWx + scheduleScan）',
      /searchViaServer\(1, false\)\) return[\s\S]{0,220}await this\.goWx\(this\.pageUrl\(1, false\)\)/.test(pageRaw) &&
      /this\.scheduleScan\(\)/.test(pageRaw))
    ok('Q8 翻页沿用服务端来源：webStatus 含服务端标记才走服务端翻页',
      /服务端只读搜索/.test(pageRaw) &&
      /webStatus[\s\S]{0,80}searchViaServer\(cur \+ 1, true\)/.test(pageRaw))

    ok('Q10 webview 覆盖默认 botbuddy/Electron UA 为正常 Chrome UA（绕开搜狗 WAF 403）',
      /const WX_UA = 'Mozilla\/5\.0[^']*Chrome\/126[^']*Safari\/537\.36'/.test(pageRaw) &&
      /wv\.setUserAgent\(WX_UA\)/.test(pageRaw))

    // Q11 真跑 /iweixin 解析器：标题/摘要/公众号/日期/封面/直链都来自真实 HTML 结构。
    const articleHtml = '<div hidden id="S:0"><article class="result-card">' +
      '<a href="http://mp.weixin.qq.com/s?__biz=MzA&amp;mid=1" data-log="{&quot;linkid&quot;:&quot;title&quot;}">走进祝桥镇</a>' +
      '<a data-log="{&quot;linkid&quot;:&quot;summary&quot;}"><p>周末去<em>祝桥</em>逛逛</p></a>' +
      '<a data-log="{&quot;linkid&quot;:&quot;metainfo&quot;}"><div><span>城市公园csgy</span><span>2026-10-12</span></div></a>' +
      '<div style="background-image:url(https://img02.sogoucdn.com/thumb?url=x&amp;appid=1)"></div>' +
      '</article></div>'
    const parsed = ws.parseIweixinResults(articleHtml, u.href)
    ok('Q11 /iweixin 解析器真跑：直链 mp.weixin.qq.com + 标题/摘要/来源/日期/封面，单页上报',
      parsed.items.length === 1 && parsed.maxPage === 1 &&
      parsed.items[0].title === '走进祝桥镇' && parsed.items[0].desc.indexOf('祝桥') >= 0 &&
      parsed.items[0].account === '城市公园csgy' && parsed.items[0].date === '2026-10-12' &&
      /^https:\/\/mp\.weixin\.qq\.com\//.test(parsed.items[0].url) &&
      /^https:\/\/img02\.sogoucdn\.com\//.test(parsed.items[0].cover), parsed.items[0])

    // Q11b 封面 URL 是带嵌套 url= 的 sogoucdn 缩略图，实测常超 300 字符；
    //      之前 clean(..., 300) 把 &appid/sign 截掉，图片必 404。真跑不能被截断。
    const longTail = '&appid=201003&sign=5E03CF81A930C2ED113C366D813F2AB0'.repeat(7)
    const longArticle = articleHtml.replace(
      'https://img02.sogoucdn.com/thumb?url=x&amp;appid=1',
      'https://img02.sogoucdn.com/thumb?url=https%3A%2F%2Fmmbiz.qpic.cn%2Fs%2F0%3Fwx_fmt%3Djpeg' + longTail)
    const longParsed = ws.parseIweixinResults(longArticle, u.href)
    ok('Q11b 封面长 URL 不被 clean(300) 截断：缩略图参数完整保留（图片可加载）',
      longParsed.items.length === 1 && longParsed.items[0].cover.length > 350 &&
      /sign=5E03CF81A930C2ED113C366D813F2AB0$/.test(longParsed.items[0].cover) &&
      wsRaw.indexOf('clean(bg[1].replace(/^["\']|["\']$/g, \'\'), 2000)') >= 0,
      longParsed.items[0] && longParsed.items[0].cover.slice(-60))

    // Q12 会话 cookie 链：渲染层取本应用 webview 分区 cookie → action 白名单校验 → 服务端使用。
    const preloadRaw = read(PRE_P)
    const mainRaw = read(MAIN_P)
    const wxActionRaw = read(path.join(SRC, 'actions', 'wxSearch.js'))
    ok('Q12 桌面复用 wxsearch 会话 cookie：IPC + 前端传递 + action 白名单校验',
      /wxGetCookies:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('wxsearch\/cookies'\)/.test(preloadRaw) &&
      /ipcMain\.handle\('wxsearch\/cookies'/.test(mainRaw) &&
      /persist:wxsearch/.test(mainRaw) &&
      /\{\s*keyword:\s*kw,\s*page,\s*cookie\s*\}/.test(pageRaw) && /api\.wxGetCookies/.test(pageRaw) &&
      /searchSogouWechat\(keyword, page, cookie \? \{ cookie \} : undefined\)/.test(wxActionRaw) &&
      /rawCookie\.length <= 2000/.test(wxActionRaw))
    // 真跑：call 返回真实 items 时，桌面 doSearch 走服务端、绝不调 webview.loadURL。
    const jsQ = ts.transpileModule(pageRaw, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
    }).outputText
    const hQ = (type, props, ...children) => ({ type, props: props || {}, children })
    const svcItems = [
      { title: '服务端甲', desc: 'd1', account: 'a1', date: '2026-01-01', cover: '', url: 'https://weixin.sogou.com/link?url=SVC_A', host: 'weixin.sogou.com' },
    ]
    const loadedQ = []
    const fakes = {
      react: { createElement: hQ, Fragment: 'fragment', default: { createElement: hQ } },
'@/components/Icon': { Ico: () => null },
      '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
      '@/wx/page-runtime': { Page: (spec) => spec },
      '@/wx': { wx: { setClipboardData: () => {} } },
      '@/lib/api': { call: async () => ({ ok: true, data: { items: svcItems, page: 1, maxPage: 3, total: '找到 1 条' } }), callAuto: async () => ({ ok: true, data: {} }) },
      './shared': {
        SubNav: () => null, loadTargetOptions: async () => ({ groups: [], channels: [] }),
        targetFromQuery: () => ({ pushTargetType: 'group', pushTargetId: '', label: '' }),
        setLastTarget: () => {}, targetLabelOf: () => '未选择', go: () => {},
      },
      './wxfind.css': {}, './push.css': {},
    }
    const sbQ = {
      exports: {}, module: { exports: {} }, console, require: (name) => {
        if (Object.prototype.hasOwnProperty.call(fakes, name)) return fakes[name]
        throw new Error('未打桩的模块: ' + name)
      },
      setTimeout: (fn) => 0, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp,
      document: { getElementById: () => null, createElement: () => ({ setAttribute() {}, addEventListener() {} }) },
      window: { botApi: { isElectron: true, onWxNotice: () => () => {} }, addEventListener() {}, removeEventListener() {} },
    }
    vm.runInNewContext(jsQ, sbQ, { filename: 'SubscribeWechatFind.page.tsx' })
    const specQ = sbQ.module.exports.SubscribeWechatFindPage || sbQ.exports.SubscribeWechatFindPage
    const instQ = Object.assign({}, specQ, {
      data: Object.assign({}, specQ.data, { keyword: '祝桥', isElectron: true, links: [], page: 1 }),
      setData(p) { Object.keys(p).forEach((k) => { this.data[k] = p[k] }) },
      say() {},
      webview: () => ({ loadURL: (u) => loadedQ.push(u), setZoomFactor() {}, getURL: () => '' }),
      goWx: async (u) => { loadedQ.push(u); return true },
      scheduleScan() {},
    })
    await specQ.doSearch.call(instQ)
    ok('Q9 真跑：服务端返回 items → doSearch 采用结果且不加载 webview',
      instQ.data.links.length === 1 && instQ.data.links[0].title === '服务端甲' &&
      loadedQ.length === 0 && /服务端只读搜索/.test(String(instQ.data.webStatus || '')),
      { links: instQ.data.links.length, loaded: loadedQ.length, status: instQ.data.webStatus })
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail) process.exitCode = 1
}

main().catch(function (e) {
  console.error('守卫自身异常：', e && e.stack)
  process.exitCode = 1
})
