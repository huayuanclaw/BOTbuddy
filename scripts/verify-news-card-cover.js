#!/usr/bin/env node
'use strict'
/**
 * 守卫：新闻图文卡「没有显示图片卡片」（2026-11-12 第 36 轮，用户两张截图）
 * ────────────────────────────────────────────────────────────────────────
 * 现象（用户实机截图 13:22，QQ 里发「财经新闻」）：
 *   ① `【财经】相关新闻（共 300 条）` 下标题已是蓝色可点链接，但**顶部没有封面图**；
 *   ② 第 3 条吐出 `3. <img src="https://static.pedaily.cn/head/css/ima` —— 上游
 *      `title` 里混了整段 HTML，被 mdSafe 原样保留、被 slice(0,48) 切成半截，
 *      里面的 URL 又被 QQ 染成裸链接。
 *
 * 根因（实证，不是猜测）：
 *   · `resolveCoverImage` 旧版**只试第一条 link**；实测中文新闻站并非每条原文页
 *     都写 og:image（澎湃文章页有、部分门户没有）⇒ 第一条无图就整条消息无图；
 *   · `mdSafe` 只转义 Markdown 元字符，不剥 HTML 标签 / 不解实体；
 *   · `metaImage` 只认 og:image / twitter:image，漏掉 itemprop=image、
 *     link[rel=image_src]、head 内 JSON-LD 等常见写法。
 *
 * 修复契约（本守卫逐条锁死）：
 *   A. 上游文本统一 plainText：先解实体再去标签，杜绝 `<img src>` 与 `&lt;img&gt;`
 *      绕过；清洗后为空 ⇒ 标题诚实降级「（上游未提供标题）」，绝不显示半截 HTML；
 *   B. 封面按展示顺序取**前 3 条真实原文链接**并行解析、按序取第一个成功，
 *      结果与网络快慢无关；候选上限硬约束，内网 / 非法 link 不进候选；
 *   C. 上游 items[].image 优先（零外网请求）；全部失败 ⇒ 无图降级，
 *      `coverReason` 只记原因短语，不含 URL / 凭据；**绝不编造图源**；
 *   D. metaImage 扩展四类真实页面声明，且绝不把 body 里的假 og:image 当封面。
 *
 * 真跑：插件纯函数直接调；桥接层用真 pluginMessage + 假库 + 桩 http +
 *       注入 coverResolver（离线零公网请求）；变异全部真跑到坏行为才翻红。
 *
 * 运行：node scripts/verify-news-card-cover.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const http = require('http')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const read = p => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const SRC = {
  news: read(P('server/plugins/news-showapi/index.js')),
  hot: read(P('server/plugins/hotsearch-showapi/index.js')),
  health: read(P('server/plugins/health-showapi/index.js')),
  bridge: read(P('server/src/pluginMessage.js')),
  cover: read(P('server/src/newsCover.js')),
}
const ENTRY = {
  news: require(P('server/plugins/news-showapi/index.js')),
  hot: require(P('server/plugins/hotsearch-showapi/index.js')),
  health: require(P('server/plugins/health-showapi/index.js')),
}
const BRIDGE = require(P('server/src/pluginMessage.js'))
const NC = require(P('server/src/newsCover.js'))

let pass = 0, fail = 0, mutations = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
function load(code, file) {
  const mod = { exports: {} }
  const req = id => {
    if (id === 'http') return http
    if (id === 'https') return require('https')
    if (id === 'url') return require('url')
    if (id.charAt(0) === '.') return require(path.resolve(path.dirname(file), id))
    return require(id)
  }
  new Function('require', 'module', 'exports', '__filename', '__dirname', code)(
    req, mod, mod.exports, file, path.dirname(file))
  return mod.exports
}
function bareUrls(s) {
  const stripped = String(s || '').replace(/!?\[[^\]\n]*\]\([^\s)]+\)/g, '')
  return stripped.match(/https?:\/\/[^\s]+/g) || []
}

const KEY = 'SECRET_APPKEY_XYZ_1234'
const CTX = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
const DIRTY = '<img src="https://static.pedaily.cn/head/css/images/imagemark.png" />'
const DIRTY_ENTITY = '&lt;img src=&quot;https://static.pedaily.cn/head/css/ima&quot;&gt;'

function fakeDb() {
  const store = {
    bot_config: [{ ownerUserId: 'u_test', botAppId: 'APPID', type: 'plugin_runtime_state', disabled: {} }],
    plugin_credentials: [{ ownerUserId: 'u_test', botAppId: 'APPID', type: 'plugin_credentials', values: { showapiAppKey: KEY } }],
  }
  const match = (row, q) => Object.keys(q || {}).every(k => String(row[k]) === String(q[k]))
  return {
    collection(n) {
      return {
        findOne: async q => (store[n] || []).find(r => match(r, q)) || null,
        insertOne: async d => { (store[n] = store[n] || []).push({ ...d }); return { insertedId: 'x' } },
        updateOne: async () => ({ modifiedCount: 1 }),
        find: () => ({ toArray: async () => (store[n] || []).slice() }),
      }
    },
  }
}
// 逐字复刻截图里的「财经新闻」上游形态：pagebean.contentlist + allNum
function queryData(items) {
  return {
    showapi_res_code: 0, showapi_res_error: '',
    showapi_res_body: {
      ret_code: 0,
      pagebean: {
        allNum: items.length, allPages: 1, currentPage: 1, maxResult: 30,
        contentlist: items.map((it, i) => ({
          id: 'n' + i,
          title: it.title === undefined ? ('财经要闻 ' + (i + 1)) : it.title,
          link: it.link || '', desc: it.desc || '',
          source: it.source || '财经网', pubDate: '2026-11-12 07:5' + i + ':00',
          channelName: '财经焦点', channelId: 'c1',
          ...(it.image ? { image: it.image } : {}),
        })),
      },
    },
  }
}
const L = i => 'https://news.example.com/article/' + i

// 端到端：真 pluginMessage.resolve + 假库 + 桩 http + 显式注入 coverResolver
async function runBridge(items, resolver, opts) {
  const o = opts || {}
  const calls = []
  const inject = {
    http: { requestJson: async () => ({ ok: true, data: queryData(items) }) },
    credentialFor: async () => KEY,
  }
  if (!o.noCoverResolver) {
    inject.coverResolver = async (u) => {
      calls.push(u)
      return resolver ? resolver(u) : { image: '', source: 'none', reason: 'NO_OG_IMAGE' }
    }
  }
  const r = await BRIDGE.resolve(fakeDb(), '财经新闻', CTX, inject)
  return { r, calls, content: String(r && r.content || '') }
}

async function main() {
  /* ═════════ A. 上游 HTML 脏文本清洗（复现截图第 3 条） ═════════ */
  section('A. 上游 HTML 清洗：不再吐 `<img src=` / 半截标签 / 裸 URL')
  {
    ok('三个插件都有 plainText，且 mdSafe 先过 plainText',
      ['news', 'hot', 'health'].every(k =>
        SRC[k].indexOf('function plainText(s)') >= 0 &&
        SRC[k].indexOf('return plainText(s).replace(') >= 0) &&
      ['news', 'hot', 'health'].every(k => typeof ENTRY[k].plainText === 'function'))

    ok('plainText 剥掉 `<img src="https://…">`（截图里被染蓝的那一段）',
      ENTRY.news.plainText(DIRTY) === '' && ENTRY.hot.plainText(DIRTY) === '' &&
      ENTRY.health.plainText(DIRTY) === '')

    ok('plainText 先解实体再去标签，`&lt;img …&gt;` 也绕不过',
      ENTRY.news.plainText(DIRTY_ENTITY) === '' &&
      ENTRY.hot.plainText(DIRTY_ENTITY) === '' &&
      ENTRY.health.plainText(DIRTY_ENTITY) === '')

    ok('script / style 整段删除，普通中文标题一字不改',
      ENTRY.news.plainText('<script>bad()</script>重磅<b>经济</b>数据') === '重磅经济数据' &&
      ENTRY.news.plainText('经济日报：长效发力稳股市') === '经济日报：长效发力稳股市' &&
      ENTRY.news.plainText('A &amp; B') === 'A & B')

    const dirtyLink = ENTRY.news.mdLink(DIRTY, 'https://www.pedaily.cn/detail/1.html')
    ok('脏标题诚实降级「（上游未提供标题）」，仍是可点链接、不留死链',
      dirtyLink === '[（上游未提供标题）](https://www.pedaily.cn/detail/1.html)')

    const reply = ENTRY.news.replyQuery([
      { title: '重磅经济数据即将发布', link: L(1), source: '中华网', pubDate: '2026-11-12 07:56:06', channelName: '国内焦点', desc: '2026年已过半' },
      { title: '经济日报：长效发力稳股市', link: L(2), source: '澎湃网', pubDate: '2026-11-12 07:58:00', channelName: '财经焦点', desc: '完善资本市场稳市机制' },
      { title: DIRTY, link: L(3), source: '<b>投资界</b>', pubDate: '2026-11-12', channelName: '', desc: DIRTY_ENTITY },
    ], '财经', 300)
    ok('整条 replyText：零 `<img`、零裸 URL、零「链接：」，第 3 条如实降级',
      reply.indexOf('<img') < 0 && reply.indexOf('static.pedaily.cn') < 0 &&
      bareUrls(reply).length === 0 && reply.indexOf('链接：') < 0 &&
      reply.indexOf('（上游未提供标题）') >= 0 && reply.indexOf('投资界') >= 0,
      { reply: reply.slice(0, 260) })
    ok('合规声明与「共 300 条」头部一字不丢',
      reply.indexOf('共 300 条') >= 0 && reply.indexOf('版权归原作者') >= 0 &&
      reply.indexOf('不得用于终端展示') >= 0)

    ok('buildQuery / buildTime 的结构化 items 也清洗（插件中心不显示 HTML）',
      SRC.news.indexOf('title: plainText(it.title)') >= 0 &&
      SRC.news.indexOf('desc: plainText(it.desc)') >= 0 &&
      SRC.hot.indexOf('title: plainText(it.title)') >= 0)
    ok('news 频道名 / health 分类·简介·详情也走清洗，不留直拼上游文本',
      SRC.news.indexOf("mdSafe(c.title) || '（上游未提供频道名）'") >= 0 &&
      SRC.health.indexOf('plainText(c.name)') >= 0 &&
      SRC.health.indexOf('const clean = plainText(it.intro)') >= 0 &&
      SRC.health.indexOf('const intro = plainText(it.intro), content = plainText(it.content)') >= 0)
  }

  /* ═════════ B. metaImage 扩展口径与 head 边界 ═════════ */
  section('B. metaImage：四类真实页面声明 + 绝不把 body 假图当封面')
  {
    const head = s => '<head>' + s + '</head>'
    ok('og:image / twitter:image / og:image:url 原有口径不回归',
      NC.metaImage(head('<meta property="og:image" content="https://a.cn/1.jpg">')) === 'https://a.cn/1.jpg' &&
      NC.metaImage(head('<meta name="twitter:image" content="//a.cn/2.jpg">')) === '//a.cn/2.jpg' &&
      NC.metaImage(head('<meta property="og:image:url" content="https://a.cn/3.jpg">')) === 'https://a.cn/3.jpg')
    ok('新增 itemprop="image"（schema.org）',
      NC.metaImage(head('<meta itemprop="image" content="https://a.cn/4.jpg">')) === 'https://a.cn/4.jpg')
    ok('新增 <link rel="image_src" href="…">',
      NC.metaImage(head('<link rel="image_src" href="http://a.cn/5.jpg">')) === 'http://a.cn/5.jpg')
    ok('新增 head 内 JSON-LD "image"',
      NC.metaImage(head('<script type="application/ld+json">{"image":"https://a.cn/6.jpg"}</script>')) === 'https://a.cn/6.jpg')
    ok('content 无引号也能读（部分站点写法）',
      NC.metaImage(head('<meta property=og:image content=https://a.cn/7.jpg>')) === 'https://a.cn/7.jpg')
    ok('无 </head> 的残页退到 <body> 之前，正文假 og:image 绝不命中',
      NC.metaImage('<body><meta property="og:image" content="https://evil.cn/x.jpg"></body>') === '' &&
      NC.metaImage(head('<meta name="x" content="y">') + '<body><img src="https://evil.cn/y.jpg"></body>') === '')
    ok('httpsify 把协议相对 / http 图统一成公网 https',
      NC.httpsify('//a.cn/x.jpg', L(1)) === 'https://a.cn/x.jpg' &&
      NC.httpsify('http://a.cn/y.jpg', L(1)) === 'https://a.cn/y.jpg' &&
      NC.httpsify('http://127.0.0.1/x.jpg', L(1)) === '')
  }

  /* ═════════ C. 封面多候选：第一条无图 → 第二条出图 ═════════ */
  section('C. 封面多候选端到端（真 pluginMessage.resolve）')
  {
    ok('桥接层：候选上限 3 + 并行解析 + 按序取第一个成功 + 空图如实降级',
      SRC.bridge.indexOf('MAX_COVER_CANDIDATES = 3') >= 0 &&
      SRC.bridge.indexOf('Promise.all(links.map') >= 0 &&
      SRC.bridge.indexOf('const hit = results.find(x => x.image)') >= 0 &&
      SRC.bridge.indexOf("reason: 'NO_ITEMS'") >= 0 &&
      SRC.bridge.indexOf("reason: 'NO_SAFE_LINK'") >= 0)

    const items = [{ link: L(1) }, { link: L(2) }, { link: L(3) }]
    // 第一条无 og:image（对齐实证里的门户页），第二条有（对齐澎湃文章页）
    const secondOnly = u => u === L(2)
      ? { image: 'https://cdn.example.com/cover2.jpg', source: 'og:image' }
      : { image: '', source: 'none', reason: 'NO_OG_IMAGE' }
    const a = await runBridge(items, secondOnly)
    ok('🚨 核心回归：第 1 条无图、第 2 条有图 ⇒ 仍然出图（旧版整条消息无图）',
      a.r.claimed === true &&
      a.content.indexOf('![封面 #480px #300px](https://cdn.example.com/cover2.jpg)\n') === 0 &&
      String(a.r.coverReason || '').indexOf('已出图') >= 0,
      { head: a.content.slice(0, 90), reason: a.r.coverReason })
    ok('标题仍可点、正文零裸 URL、无 `<img` 漏出',
      a.content.indexOf('[财经要闻 1](') >= 0 && bareUrls(a.content).length === 0 &&
      a.content.indexOf('<img') < 0)

    const b = await runBridge(items, secondOnly, { noCoverResolver: true })
    ok('离线守卫（桩 http 且无 coverResolver）→ 零公网封面请求、消息照发',
      b.r.claimed === true && b.content.indexOf('![') < 0 &&
      b.content.indexOf('[财经要闻 1](') >= 0)

    const c = await runBridge(items, () => ({ image: '', source: 'none', reason: 'NO_OG_IMAGE' }))
    ok('全部候选无图 ⇒ 如实无图降级，文字一字不丢、不产残缺 `![`',
      c.r.claimed === true && c.content.indexOf('![') < 0 &&
      c.content.indexOf('[财经要闻 1](') >= 0 &&
      String(c.r.coverReason || '').indexOf('无图降级') >= 0 &&
      String(c.r.coverReason || '').indexOf('NO_OG_IMAGE') >= 0)

    const d = await runBridge([
      { link: L(1), image: 'https://upstream.example.com/pic.jpg' },
      { link: L(2) }, { link: L(3) },
    ], secondOnly)
    ok('上游 items[].image 优先：零解析调用，封面逐字用上游图',
      d.calls.length === 0 &&
      d.content.indexOf('![封面 #480px #300px](https://upstream.example.com/pic.jpg)\n') === 0)

    const e = await runBridge([
      { link: L(1) }, { link: L(2) }, { link: L(3) }, { link: L(4) }, { link: L(5) },
    ], secondOnly)
    ok('候选上限硬约束：5 条链接最多解析 3 条（不放大外网请求）', e.calls.length === 3)

    const f = await runBridge([
      { link: 'http://127.0.0.1/x' }, { link: 'file:///etc/passwd' },
      { link: L(2) }, { link: L(2) },
    ], secondOnly)
    ok('内网 / 非 http(s) link 不进候选、重复 link 去重（SSRF 边界不松）',
      f.calls.length === 1 && f.calls[0] === L(2) &&
      f.content.indexOf('![封面') === 0)

    ok('coverReason 只记原因短语：不含任何 URL、不含 AppKey、不含原文正文',
      [a.r, c.r, d.r, e.r].every(x => {
        const s = String(x.coverReason || '')
        return s.indexOf('http') < 0 && s.indexOf(KEY) < 0 && s.length < 160
      }))

    ok('网关把 coverReason 记进日志（实机可定位「为什么没图」）',
      read(P('server/src/qqGateway.js')).indexOf("'图文卡封面 ' + pr.coverReason") >= 0)
  }

  /* ═════════ D. 变异翻红 ═════════ */
  section('D. 变异（逐字替换后真跑，必须翻红）')
  {
    const badNews = load(replaceOnce(SRC.news,
      "return plainText(s).replace(/[*_`\\[\\]()]/g, ' ').replace(/\\s+/g, ' ').trim()",
      "return String(s == null ? '' : s).replace(/[*_`\\[\\]()]/g, ' ').replace(/\\s+/g, ' ').trim()",
      'M1 mdSafe 不再清洗 HTML'), P('server/plugins/news-showapi/index.js'))
    const r1 = badNews.replyQuery([{ title: DIRTY, link: L(3), source: '投资界', desc: '' }], '财经', 1)
    // 脏标签里的 URL 在 `[标题](链接)` 内部时会被 bareUrls 连同 markdown 链接一起剥掉，
    // 但 `<img src="https://…` 本身就是 QQ 会染蓝的裸 HTML —— 按截图口径直接查标签。
    ok('M1 mdSafe 退回不清洗 → `<img src=` 与标签内 URL 重新漏出（翻红）',
      r1.indexOf('<img') >= 0 && /<img[^>]*src="https?:\/\//.test(r1), r1.slice(0, 140))
    mutations++

    // 桥接层变异：只试 1 条 / 编造图源 / 放开候选上限
    const mutantBridge = (from, to, label) => load(replaceOnce(SRC.bridge, from, to, label),
      P('server/src/pluginMessage.js'))
    const two = [{ link: L(1) }, { link: L(2) }, { link: L(3) }]
    const secondOnly = u => u === L(2)
      ? { image: 'https://cdn.example.com/cover2.jpg', source: 'og:image' }
      : { image: '', source: 'none', reason: 'NO_OG_IMAGE' }

    const badOne = mutantBridge('MAX_COVER_CANDIDATES = 3', 'MAX_COVER_CANDIDATES = 1', 'M2 只试第一条')
    const calls2 = []
    const m2 = await badOne.resolve(fakeDb(), '财经新闻', CTX, {
      http: { requestJson: async () => ({ ok: true, data: queryData(two) }) },
      credentialFor: async () => KEY,
      coverResolver: async u => { calls2.push(u); return secondOnly(u) },
    })
    ok('M2 只试第一条 link → 第 2 条有图仍无图（翻红，正是用户截图现象）',
      String(m2.content).indexOf('![封面') < 0 && calls2.length === 1)
    mutations++

    const badFake = mutantBridge(
      "return hit || { image: '', source: 'none', reason: results.map(x => x.reason).join('|') }",
      "return hit || { image: 'https://fake.example.com/placeholder.jpg', source: 'fabricated', reason: '' }",
      'M3 无图时编造图源')
    const m3 = await badFake.resolve(fakeDb(), '财经新闻', CTX, {
      http: { requestJson: async () => ({ ok: true, data: queryData(two) }) },
      credentialFor: async () => KEY,
      coverResolver: async () => ({ image: '', source: 'none', reason: 'NO_OG_IMAGE' }),
    })
    ok('M3 全失败时编造占位图 → 出现假封面且伪装成「已出图」（翻红）',
      String(m3.content).indexOf('![封面') === 0 &&
      String(m3.content).indexOf('fake.example.com') >= 0 &&
      String(m3.coverReason).indexOf('已出图') >= 0)
    mutations++

    const badCap = mutantBridge('MAX_COVER_CANDIDATES = 3', 'MAX_COVER_CANDIDATES = 999', 'M4 放开候选上限')
    const calls4 = []
    await badCap.resolve(fakeDb(), '财经新闻', CTX, {
      http: { requestJson: async () => ({ ok: true, data: queryData([{ link: L(1) }, { link: L(2) }, { link: L(3) }, { link: L(4) }, { link: L(5) }]) }) },
      credentialFor: async () => KEY,
      coverResolver: async u => { calls4.push(u); return { image: '', source: 'none', reason: 'NO_OG_IMAGE' } },
    })
    ok('M4 放开候选上限 → 5 条链接全打（翻红，外网请求被放大）', calls4.length === 5)
    mutations++

    const badCover = load(replaceOnce(SRC.cover,
      "if (!/itemprop\\s*=\\s*[\"']?\\s*image\\b/i.test(tag)) continue",
      'if (true) continue', 'M5 去掉 itemprop 口径'),
      P('server/src/newsCover.js'))
    ok('M5 去掉 itemprop=image → schema.org 站点重新无图（翻红）',
      badCover.metaImage('<head><meta itemprop="image" content="https://a.cn/4.jpg"></head>') === '')
    mutations++

    const badHead = load(replaceOnce(SRC.cover,
      "const cut = end >= 0 ? end : (body >= 0 ? body : HEAD_SCAN)",
      'const cut = end >= 0 ? end : HEAD_SCAN', 'M6 去掉 body 截断'),
      P('server/src/newsCover.js'))
    ok('M6 去掉 <body> 截断 → 正文假 og:image 被当封面（翻红）',
      badHead.metaImage('<body><meta property="og:image" content="https://evil.cn/x.jpg"></body>') !== '')
    mutations++
  }

  console.log('\n────────────────────────────────────────────')
  console.log(`结果：${pass} 通过 / ${fail} 失败 / 变异 ${mutations} 组`)
  if (fail) { console.log('失败项：'); bad.forEach(x => console.log('  - ' + x)); process.exitCode = 1 }
  else console.log('✅ 全部通过 —— 新闻图文卡「无封面 + HTML 漏出」契约锁死')
}
main().catch(e => { console.error('守卫异常：', e && e.stack || e); process.exitCode = 1 })
