/**
 * 守卫：📰 新闻速递 / 📢 公众号图文「热搜榜卡片 + 点击看详情」契约（2026-09-30）
 * ────────────────────────────────────────────────────────────────────────
 * 背景（用户反馈「推送的新闻和公众号内容，需要点击阅读全文」）：
 *
 *  🚨 改造前：news / wechatMp 的推送是**一条纯文本列表** ⇒ 群里只能看标题，
 *     想看原文没有任何入口。参考形态：新闻=「微博热搜榜」、公众号=「公众号文章热点」。
 *
 *  🚨 改造后：`_taskBuildFeed` 产出 **markdown 卡片 + 每条一个 type=2 指令按钮**，
 *     data = `热搜 <关键词>` / `搜文 <关键词>` ⇒ webhook 回**来源页链接**。
 *     热搜词条本身**没有正文**（微博/微信都有登录墙）⇒ 只能给「真实可点的公开入口页」，
 *     绝不抓正文、更不编造内容。这条边界必须被守卫钉住。
 *
 *  本守卫锁死的 6 类回归：
 *   ① 抓取侧必须**带来源链接**（微博搜索页 / 知乎原题 / 本地池 url 置空，不编假链接）
 *   ② 构建侧必须**发卡片**（media=null，否则走富媒体路径，键盘根本挂不上）
 *   ③ 按钮必须**有归宿**（webhook 登记 + 路由；死按钮 = 点了毫无反应且不报错）
 *   ④ 关键词**含空格**时必须整段拼回（`油价 黄金` 不能被截成 `油价`）
 *   ⑤ 无条目时**不挂键盘**（不留一排点了没反应的死按钮）
 *   ⑥ 🚨 **按钮回流不得被 runCommand 的早期 news 分支截获**（2026-09-30 线上回归：
 *      卡片/按钮渲染正常但点了无有效响应 —— 「登记了、路由了」≠「到得了」）
 *
 * 运行：node scripts/verify-news-hotsearch-card.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const read = (p) => fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''

const apiSrc = read(P('cloudfunctions', 'qq-bot-api', 'index.js'))
const whSrc = read(P('cloudfunctions', 'qq-bot-webhook', 'index.js'))
const feSrc = read(P('miniprogram', 'pages', 'subscribe', 'push', 'index.js')) // 2026-10-08：_previewSkeleton / _previewMediaLine 已随「定时内容推送」抽离到 push 子页

const checks = []
const check = (name, cond, detail) => checks.push({ name, ok: !!cond, detail: detail || '' })

/* ── 提取：顶层 function（花括号配平，提取不到即判失败，防「对着空串静默为真」）── */
function fnBody(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return ''
  let i = src.indexOf('{', m.index)
  if (i < 0) return ''
  let depth = 0
  for (let j = i; j < src.length; j++) {
    const c = src[j]
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(m.index, j + 1) }
  }
  return ''
}

// Page() 里的方法（2 空格缩进 + `},` 收尾）用另一套提取
function methodBody(src, name) {
  const m = src.match(new RegExp('\\n  (?:async )?' + name + '\\s*\\([\\s\\S]*?\\n  \\},'))
  return m ? m[0] : ''
}

const fetchHot = fnBody(apiSrc, '_fetchHotListDetailed')
const buildFeed = fnBody(apiSrc, '_taskBuildFeed')
const fetchFeed = fnBody(apiSrc, '_taskFetchFeed')
const hotReply = fnBody(whSrc, '_hotDetailReply')
const runCmd = fnBody(whSrc, 'runCommand')                      // 命令总路由（含 news 分支）
const previewSkeleton = methodBody(feSrc, '_previewSkeleton')   // Page 方法
const previewMediaLine = fnBody(feSrc, '_previewMediaLine')     // 顶层函数

const extracted = { fetchHot, buildFeed, fetchFeed, hotReply, runCmd, previewSkeleton, previewMediaLine }
const missed = Object.keys(extracted).filter(k => !extracted[k])
check(
  '关键函数均可从源码提取（提取数>0，防假绿）',
  missed.length === 0 && fetchHot.length > 200 && buildFeed.length > 500 && runCmd.length > 500,
  '缺失：' + missed.join(', ') + '（改名/搬家后必须同步改守卫）'
)

/* ── A. 抓取侧：必须带来源链接 ── */
check(
  '微博热搜带来源页（s.weibo.com 搜索聚合页，且做 URL 编码）',
  /https:\/\/s\.weibo\.com\/weibo\?q='\s*\+\s*encodeURIComponent\(/.test(fetchHot),
  '热搜只有词条 ⇒ 来源页就是它唯一诚实的「详情」入口'
)
check(
  '知乎热榜回原题链接（取不到才回落 zhihu 搜索页）',
  /zhihu\.com\/search\?q='\s*\+\s*encodeURIComponent\(/.test(fetchHot) &&
    /\(it && it\.target\)/.test(fetchHot) && /t\.url/.test(fetchHot),
  '知乎题目本身有原链，别一律退化成搜索页'
)
check(
  '本地兜底池的 url 置空（绝不编造假链接）',
  (() => {
    const i = fetchHot.indexOf('// ③')
    if (i < 0) return false
    const poolPart = fetchHot.slice(i)
    return /url:\s*''/.test(poolPart) && !/url:\s*'https:/.test(poolPart)
  })(),
  '池内是编好的占位标题 ⇒ 没有真实来源页，必须置空让前端不挂按钮'
)
check(
  '抓取条数夹在 TASK_FEED_MAX_ITEMS 内',
  /TASK_FEED_MAX_ITEMS/.test(fetchHot),
  '数量上限须与构建侧同口径，避免卡片超长'
)

/* ── B. 构建侧：必须发卡片（media=null），否则键盘挂不上 ── */
check(
  '_taskBuildFeed 产出 card.markdown + keyboard',
  /card:\s*\{\s*markdown:\s*\{\s*content:/.test(buildFeed) && /keyboard:\s*keyboard/.test(buildFeed),
  '热点/公众号曾只回纯文本 ⇒ 群里没有任何点击入口'
)
check(
  '_taskBuildFeed 的 media 必须为 null（否则走富媒体路径，卡片不会发）',
  /media:\s*null/.test(buildFeed),
  '_taskDeliver 里 media 分支优先于 card 分支 ⇒ 非 null 时键盘永不出现'
)
check(
  '卡片正文用 _subMdSafe 收口（防止标题里的 * _ [ ] ( ) 破坏 markdown）',
  /_subMdSafe\(it\.text\)/.test(buildFeed),
  '热搜/文章标题常含括号与下划线，不收口会把卡片撑坏'
)
check(
  '榜头形态对齐参考图（🔥 微博热搜榜 / 📢 公众号文章热点）',
  /微博热搜榜/.test(buildFeed) && /公众号文章热点/.test(buildFeed),
  '用户明确要求「新闻优化成微博热搜、公众号优化成公众号文章热点」'
)
check(
  '_taskBuildFeed 用带链接的 _fetchHotListDetailed（不再吃早报的 _dailyFetchNews）',
  /_fetchHotListDetailed\(/.test(buildFeed) && !/_dailyFetchNews\(/.test(buildFeed),
  '与早报 news 模块解耦：改这里不能波及每日早报'
)

/* ── C. 按钮：type=2 指令按钮 + data 前缀 + 每行 ≤5 ── */
check(
  '按钮是指令按钮（action.type=2，与「阅读全文」同一套机制）',
  /type:\s*2,\s*permission:\s*\{\s*type:\s*2\s*\}/.test(buildFeed),
  'type=2 点击后把 data 作为消息发回机器人 ⇒ webhook 才能承接'
)
check(
  '按钮 data = `热搜/搜文 <关键词>`（cmd 按源分派）',
  /const cmd = isMp \? '搜文' : '热搜'/.test(buildFeed) &&
    /data:\s*cmd \+ ' ' \+ String\(it\.text \|\| ''\)\.trim\(\)/.test(buildFeed),
  'data 不带前缀 ⇒ 回流后命中不了任何命令（死按钮）'
)
check(
  '按钮每行 ≤5（QQ 内联键盘限制）',
  /for \(let i = 0; i < btns\.length; i \+= 5\)/.test(buildFeed),
  '超过 5 个按钮/行会被平台截断或直接拒发'
)
check(
  '按钮数量上限 10（与参考图一致）',
  /items\.slice\(0, 10\)\.map/.test(buildFeed),
  '热搜榜取前 10 条即可，铺太多行会把卡片撑爆'
)
check(
  '🚨 无条目时不挂键盘（items.some 兜底）',
  /items\.some\(it => String\(it\.text \|\| ''\)\.trim\(\)\)/.test(buildFeed) &&
    /\?\s*\{\s*content:\s*\{\s*rows:\s*rows\s*\}\s*\}\s*:\s*null/.test(buildFeed),
  '空列表还挂键盘 ⇒ 一排点了没反应的死按钮'
)
check(
  '保留纯文本兜底（卡片失败 / 频道 / 老调用点仍能发）',
  /textLines/.test(buildFeed) && /text:\s*textLines\.join\('\\n'\)/.test(buildFeed),
  '_taskDeliver 卡片失败会回落 text；频道只认 text'
)
check(
  'meta 供预览用（kind:list + list + clickable）',
  /kind:\s*'list'/.test(buildFeed) && /list:/.test(buildFeed) && /clickable:\s*!!keyboard/.test(buildFeed),
  '订阅中心预览要靠它如实说明「带可点按钮」'
)

/* ── D. RSS 聚合源也要带原文链接 ── */
check(
  '自建 RSS 源解析出原文链接（<link> 元素 / <link href> 属性两种）',
  /<link\\b\[\^>\]\*>\(\[\\s\\S\]\*\?\)<\\\/link>/i.test(fetchFeed) &&
    /href\\s\*=\\s\*\["'\]\(\[\^"'\]\+\)\["'\]/i.test(fetchFeed),
  'RSS 2.0 用元素、Atom 用属性；只认一种会漏一半源'
)
check(
  '_taskFetchFeed 条目升级为 { text, url } 且 http 升 https',
  /items\.push\(\{\s*text:\s*t,\s*url:/.test(fetchFeed) && /replace\(\/\^http:\/i,\s*'https:'\)/.test(fetchFeed),
  '小程序 webview / QQ 打开 http 会被拦；原文链接必须 https'
)

/* ── E. webhook：登记 + 路由 + 关键词整段拼回 ── */
check(
  "_KNOWN_CMD_SLOTS 登记了 '热搜' 与 '搜文'（按钮有归宿，非死按钮）",
  /'热搜','搜文'/.test(whSrc),
  '未登记 ⇒ _matchCmdSlot 不认，按钮点了没反应'
)
check(
  'webhook 路由 `热搜` / `搜文`（紧随「全文」分支）',
  /pr\[0\] === '热搜' \|\| pr\[0\] === '搜文'/.test(whSrc) && /_hotDetailReply\(pr\[0\]/.test(whSrc),
  '登记了但没路由 → 同样点不动'
)
check(
  '🚨 关键词用 pr.slice(1).join(\' \') 整段拼回（含空格词不被截断）',
  /pr\.slice\(1\)\.join\(' '\)\.trim\(\)/.test(whSrc),
  '「油价 黄金」只取 pr[1] 会变成「油价」⇒ 回一个错的来源页'
)
check(
  '路由位置早于二级菜单分支（不被菜单/模块误命中）',
  whSrc.indexOf("pr[0] === '热搜'") > 0 &&
    whSrc.indexOf("pr[0] === '热搜'") < whSrc.indexOf("mp[0] === '菜单'"),
  '放到菜单分支之后就永远轮不到它（菜单会先 return）'
)
check(
  '_hotDetailReply 回真实公开入口页（微博搜索 / 搜狗微信）',
  /https:\/\/s\.weibo\.com\/weibo\?q=' \+ q/.test(hotReply) &&
    /https:\/\/weixin\.sogou\.com\/weixin\?type=2&query=' \+ q/.test(hotReply),
  '公众号无公开文章接口 ⇒ 只能给公开搜索入口，并如实说明边界'
)
check(
  '跨副本一致：api 与 webhook 用的是同一个微博来源页基址',
  /https:\/\/s\.weibo\.com\/weibo\?q=/.test(fetchHot) && /https:\/\/s\.weibo\.com\/weibo\?q=/.test(hotReply),
  '两份副本各写一个域名 ⇒ 卡片与回链指向不同站点（用户会懵）'
)
check(
  'webhook 如实标注能力边界（热搜词条无正文 / 微信无公开接口）',
  /热搜词条本身没有正文/.test(hotReply) && /微信没有公开的文章列表接口/.test(hotReply),
  '不许把「跳搜索页」吹成「读原文」'
)

/* ── F. 前端：示意与形态说明同步 ── */
check(
  '_previewSkeleton 的 news/wechatMp 分支已升级为「微博热搜榜 / 公众号文章热点 + 可点按钮」',
  /🔥 微博热搜榜/.test(previewSkeleton) && /📢 公众号文章热点/.test(previewSkeleton) &&
    /数字按钮/.test(previewSkeleton),
  '示意与实发不一致＝预览骗人'
)
check(
  '_previewMediaLine 识别键盘卡片并如实说明「点数字回来源页链接」',
  /it\.card\.keyboard/.test(previewMediaLine) && /来源页链接/.test(previewMediaLine),
  '带按钮的卡片若被描述成「图片挂在卡片里」就是误导'
)

/* ── G. 🚨 回归钉：按钮回流不得被 runCommand 的早期新闻分支截获（2026-09-30 线上实测）──
 * 现象：卡片与按钮都渲染正常，但**点数字按钮毫无有效响应**（回的还是同一份热榜列表）。
 * 根因：`handleMessage` 无斜杠路径先跑 `runCommand('/' + text)`，而 `runCommand` 里有一条
 *       早于模块分派的 news 分支 `cmd === '热搜'`，把按钮 data `热搜 <词条>` 直接吃掉并
 *       return ⇒ `dispatchModuleCommand` 里的 `_hotDetailReply` **永远不可达**。
 *      （该分支自己的注释也写着「此处保留分支仅作为兼容兜底，正常情况下不会执行到」。）
 * 契约：runCommand 必须对「带参数的热搜/搜文」提前 return null 豁免，且裸指令老行为不变。
 * ── */
check(
  'runCommand 对「热搜/搜文 <关键词>」提前豁免（return null 交给模块分派）',
  /\(\s*cmd === '热搜' \|\| cmd === '搜文'\s*\)\s*&&\s*arg\s*\)\s*return null/.test(runCmd),
  '🚨 漏了这条 ⇒ 按钮点击被 news 分支截获，_hotDetailReply 永远不可达（点了像没反应）'
)
check(
  '豁免位置早于 runCommand 内的 news 分支（同函数体内比较）',
  (() => {
    const def = runCmd.indexOf("cmd === '热搜' || cmd === '搜文'")
    const news = runCmd.indexOf("cmd === '新闻'")
    return def > 0 && news > 0 && def < news
  })(),
  '豁免写在 news 分支之后就等于没写（news 先 return 了）'
)
check(
  '豁免条件必须带 `&& arg`（裸「热搜」仍走 news 分支出热榜列表，老行为不回归）',
  /&&\s*arg\s*\)\s*return null/.test(runCmd),
  '无条件豁免会让裸「热搜」这条既有命令失效'
)
check(
  'handleMessage 无斜杠路径确为 runCommand → dispatchModuleCommand 两段式（豁免才有效）',
  /reply = await runCommand\('\/' \+ text, ctx\)/.test(whSrc) &&
    whSrc.indexOf("reply = await runCommand('/' + text, ctx)") <
    whSrc.indexOf('if (!reply) reply = await dispatchModuleCommand(text, ctx)'),
  '两段式一旦调换/合并，本契约失效 ⇒ 守卫必须同批修'
)

/* ── 输出 ── */
let failed = 0
console.log('══════ 守卫：新闻 / 公众号「热搜榜卡片 + 点击看详情」══════')
for (const c of checks) {
  console.log('  ' + (c.ok ? '✅' : '❌') + ' ' + c.name + (c.ok ? '' : '\n       ↳ ' + c.detail))
  if (!c.ok) failed++
}
console.log('')
if (failed) {
  console.log('❌ ' + failed + ' 项未通过（卡片没发 / 死按钮 / 关键词被截断 / 预览骗人）')
  process.exit(1)
}
console.log('✅ 全部 ' + checks.length + ' 项通过')
process.exit(0)
