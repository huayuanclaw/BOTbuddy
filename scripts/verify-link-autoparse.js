/**
 * 守卫：🔗 群内自动解析（2026-10-06）
 * ────────────────────────────────────────────────────────────────────────
 * 需求：让机器人监听群消息，自动识别链接并解析推送（标题 / 摘要 / 封面 + 打开按钮）。
 *
 * 参考实现（用户粘贴的第三方版本）与本项目铁律冲突的四处，本守卫逐条锁死：
 *   ① 在 webhook 里串行做「解析 + 上传 + 发送」
 *      ⇒ webhook 只有 15s 硬边界，且包体大、冷启动贵。改为**入站只做「检测 + 一次转交」**，
 *        抓取/发送下沉到 api（25s）。cloud.callFunction 一旦发出，子函数在独立容器里跑。
 *   ② 在 webhook 读一份自己的配置来决定「要不要解析」
 *      ⇒ 与小程序写进 linkParserConfigs(_id=linkcfg_<groupId>) 的**不是同一份口径**，
 *        会出现「小程序里关掉了、webhook 还在发」。判定必须**服务端查库**。
 *   ③ 默认开启自动解析
 *      ⇒ 群里每来一条链接都回一张卡片 = 刷屏，主动消息还有频控。默认 **关闭**，管理员显式开启。
 *   ④ 解析失败就静默 continue
 *      ⇒ 失败原因不许被吞（项目既有铁律）。
 *
 * 锁死的契约：
 *   A. webhook：passive 只做检测 + 一次转交；不再自读配置、不再自己发「识别到链接」。
 *   B. api：linkparser/autoParse 路由存在；先查配置 → 再解析 → 再发送；凭证严禁 fallback。
 *   C. 安全缺省：autoEnabled 默认 false（云端 + 小程序两份默认值同口径）。
 *   D. 卡片：链接走 action.type=0 跳转按钮，正文**不放裸 URL**；URL 非法不挂死按钮（vm 真跑）。
 *   E. 频控闸门 linkAutoGuard：只查 auto:true 流水；被跳过时**不写流水**（否则冷却永不退）。
 *   F. 发送超时按「可能已发出」处理（用 e.__timeout 标记，禁字符串匹配 'timeout'）。
 *
 * 运行：node scripts/verify-link-autoparse.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const read = (p) => fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''

const apiSrc = read(P('cloudfunctions', 'qq-bot-api', 'index.js'))
const gsSrc = read(P('cloudfunctions', 'qq-bot-api', 'group_services.js'))
const whSrc = read(P('cloudfunctions', 'qq-bot-webhook', 'index.js'))
const gtSrc = read(P('cloudfunctions', 'qq-bot-webhook', 'group_tools.js'))
const miniSrc = read(P('miniprogram', 'pages', 'admin', 'linkparser', 'index', 'index.js'))
// 订阅中心 → 链接解析 的跳转入口（2026-10-06 新增）
const subWxml = read(P('miniprogram', 'pages', 'subscribe', 'index', 'index.wxml'))
const subJs = read(P('miniprogram', 'pages', 'subscribe', 'index', 'index.js'))

const checks = []
const check = (name, cond, detail) => checks.push({ name, ok: !!cond, detail: detail || '' })

/* ── 提取：顶层 function（花括号配平；提取不到即判失败，防「对着空串静默为真」）── */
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
// 🚨 先归一化行尾：api / webhook 可能是 CRLF，按 `\n}` 截断会永远匹配不到（守卫自己先崩）
const norm = (s) => String(s || '').replace(/\r\n/g, '\n')

const apiH = fnBody(norm(apiSrc), 'handleLinkAutoParse')
const apiCard = fnBody(norm(apiSrc), '_linkAutoCard')
const apiImgMdOk = fnBody(norm(apiSrc), '_imgMdOk')
const apiSubMdSafe = fnBody(norm(apiSrc), '_subMdSafe')
const gsGuard = fnBody(norm(gsSrc), 'linkAutoGuard')
const gsRecord = fnBody(norm(gsSrc), 'linkAutoRecord')
const gtPassive = fnBody(norm(gtSrc), 'passive')
const gtUrls = fnBody(norm(gtSrc), '_linkUrlsOf')

const extracted = { apiH, apiCard, apiImgMdOk, apiSubMdSafe, gsGuard, gsRecord, gtPassive, gtUrls }
const missed = Object.keys(extracted).filter(k => !extracted[k])
check(
  '关键函数均可从源码提取（防假绿：提取不到即失败）',
  missed.length === 0 && apiH.length > 1500 && apiCard.length > 400 && gsGuard.length > 600 && gtPassive.length > 400,
  '缺失：' + missed.join(', ') + '（改名/搬家后必须同步改守卫）'
)

/* ── A. webhook：只做「检测 + 一次转交」── */
check(
  'A1 passive 通过一次转交把链接交给 api（action=`linkparser/autoParse`）',
  /opts\.callApi\('linkparser\/autoParse'/.test(gtPassive),
  '入站自己解析 = 15s 硬边界必炸；必须转交 api（25s）'
)
check(
  'A2 🚨 passive **不再自读链接配置**（cfgOf(C.LINK) 已移除）—— 判定必须服务端查库',
  !/cfgOf\(C\.LINK/.test(gtPassive) && !/cfgOf\(C\.LINK/.test(norm(gtSrc)),
  '入站读的是「按 botAppId+groupId 查」的那份，与小程序写进 linkcfg_<groupId> 的不是同一份 ⇒ 小程序关掉了 webhook 还在发'
)
{
  // 🚨 进程内未 await 的发送会被静默中断（webhook 15s）：链接分支**不得**自己 sendGroupMessage。
  //    防刷屏的两处（禁言 / 提醒）保留 —— 只截到「防刷屏」标记之前判断。
  const cut = gtPassive.indexOf('── 防刷屏 ──')
  const head = cut > 0 ? gtPassive.slice(0, cut) : gtPassive
  check(
    'A3 链接分支不再自己发送（未 await 的进程内发送会被静默中断）',
    cut > 0 && !/sendGroupMessage/.test(head) && !/'🔗 识别到链接：'/.test(head),
    '把发送留在 webhook ⇒ 父函数返回后被冻结，群里什么也收不到且不报错'
  )
}
check(
  'A4 一次转交只带**身份原料**（botAppId/groupId/userId/msgId/urls），不带任何判定结果',
  /botAppId: ctx\.botAppId \|\| ''/.test(gtPassive) && /groupId: ctx\.targetId/.test(gtPassive) &&
    /userId: ctx\.userKey \|\| ''/.test(gtPassive) && /urls/.test(gtPassive) &&
    !/allowed:/.test(gtPassive) && !/autoEnabled/.test(gtPassive),
  '把判定结果从入站传给服务端 = 可被伪造（项目铁律：判权不得跨函数传递）'
)
check(
  'A5 `_linkUrlsOf` 去重 + 按 LINK_AUTO_URL_CAP 截断（一条消息最多 3 个链接）',
  /out\.indexOf\(u\) < 0/.test(gtUrls) && /out\.length < LINK_AUTO_URL_CAP/.test(gtUrls),
  '不截断 ⇒ 一条广告里 20 个链接就会连发 20 条（刷屏 + 撞频控）'
)
check(
  'A6 webhook 调 passive 时带上 msgId（便于与 api 侧流水对账）',
  /groupTools\.passive\(Object\.assign\(\{\}, ctx, \{ text: text, msgId: msgId \|\| '' \}\)/.test(norm(whSrc)),
  '无 msgId ⇒ 线上排查时无法把「群里的那条消息」和「解析流水」对上'
)

/* ── B. api：服务端判权 + 顺序 + 凭证 ── */
check(
  "B1 api 有 `linkparser/autoParse` 路由",
  /case 'linkparser\/autoParse':\s+return await handleLinkAutoParse\(event\)/.test(norm(apiSrc)),
  '没有路由 ⇒ webhook 转交过去拿到「未知操作」，自动解析整体静默失效'
)
check(
  'B2 🚨 绝不信 event 里的开关，一律服务端查库（linkGetConfig）',
  /groupServices\.linkGetConfig\(\{ groupId \}\)/.test(apiH) &&
    !/event\.autoEnabled|ev\.autoEnabled|event\.enabled\b|ev\.enabled\b|event\.allowed|ev\.allowed/.test(apiH),
  '读 event 里的 enabled ⇒ 入站（或任何调用方）可以自己给自己开权限'
)
{
  const iCfg = apiH.indexOf('linkGetConfig(')
  const iGuard = apiH.indexOf('linkAutoGuard(')
  const iParse = apiH.indexOf('linkParse(')
  const iSend = apiH.indexOf('sendGroupMessage(')
  check(
    'B3 顺序正确：查配置 → 闸门 → 解析 → 发送',
    iCfg >= 0 && iCfg < iGuard && iGuard < iParse && iParse < iSend,
    '顺序错 ⇒ 未开启的群也会先抓一遍 OG（白烧网络 + 落脏流水）'
  )
}
check(
  'B4 凭证走 `_clientForBotApp(appId)` 且**严禁 fallback**（拿不到即失败）',
  /const bot = await _clientForBotApp\(appId\)/.test(apiH) && /if \(bot\.err\) return fail\(bot\.err, 500\)/.test(apiH),
  'fallback 到系统机器人 ⇒ 卡片会发到别人名下 / 别人的群'
)
check(
  'B5 发送用 `bot.api.sendGroupMessage`（按 botAppId 取到的凭证），不用全局 qq',
  /bot\.api\.sendGroupMessage\(groupId/.test(apiH) && !/[^.]\bqq\.sendGroupMessage/.test(apiH),
  '用全局 qq ⇒ 多机器人场景下永远发到系统机器人'
)

/* ── C. 安全缺省：默认关闭 ── */
{
  const gsDef = /const LINK_CFG_DEFAULTS = \{[\s\S]*?\n\}/.exec(norm(gsSrc))
  const miniDef = /const CFG_DEFAULTS = \{[\s\S]*?\n\}/.exec(norm(miniSrc))
  check(
    'C1 🚨 云端默认 `autoEnabled: false`（群里每来一条链接都回 = 刷屏，必须管理员显式开启）',
    !!gsDef && /autoEnabled:\s*false/.test(gsDef[0]),
    '默认开启 ⇒ 存量群全部突然开始自动回复，且撞主动消息频控'
  )
  check(
    'C2 🚨 小程序默认值与云端同口径（autoEnabled: false），避免前端显示「关」后端按「开」跑',
    !!miniDef && /autoEnabled:\s*false/.test(miniDef[0]),
    '两处默认值不一致 = 又一个「两份副本」坑'
  )
  check(
    'C3 数值项有合法区间且写入时被夹取（LINK_AUTO_CLAMP 在 linkUpdateConfig 中生效）',
    /const LINK_AUTO_CLAMP = \{/.test(norm(gsSrc)) &&
      /for \(const k of Object\.keys\(LINK_AUTO_CLAMP\)\)/.test(norm(gsSrc)) &&
      /safe\[k\] = _linkClampInt\(safe\[k\], c\[0\], c\[1\], c\[2\]\)/.test(norm(gsSrc)),
    '不夹取 ⇒ 上限填 99999 就等于没有闸门'
  )
}

/* ── D. 卡片：按键推送 + 正文无裸 URL（vm 真跑）── */
check(
  'D1 卡片按钮是 **action.type=0 跳转按钮**（点击直接打开，不把文本发回机器人）',
  /action:\s*\{\s*type:\s*0,\s*permission:\s*\{\s*type:\s*2\s*\},\s*data:\s*u,/.test(apiCard) &&
    !/type:\s*2,/.test(apiCard),
  'type=2 是指令按钮 ⇒ 点了不跳转，只多一条消息'
)
check(
  'D2 URL 非法 ⇒ keyboard=null（绝不留死按钮）',
  /const keyboard = \/\^https\?:\\\/\\\/\/i\.test\(u\) \?[\s\S]*?: null/.test(apiCard),
  '无条件挂按钮 ⇒ 没链接时用户点了毫无反应'
)
check(
  'D3 标题/摘要走 `_subMdSafe` 收口（* _ [ ] ( ) 会破坏 markdown 语法，整条发送失败）',
  /_subMdSafe\(info\.title\)/.test(apiCard) && /_subMdSafe\(String\(info\.description\)/.test(apiCard),
  '不收口 ⇒ 标题含括号时整条卡片发不出去'
)
{
  const parts = [apiImgMdOk, apiSubMdSafe, apiCard]
  check('D4 真跑前置：`_imgMdOk` / `_subMdSafe` / `_linkAutoCard` 全部提取到',
    parts.every(Boolean) && parts.every(p => p.length > 60), '提取失败')
  if (parts.every(Boolean)) {
    let card = null
    try {
      const ctx = vm.createContext({})
      vm.runInContext(parts.join('\n') + '\nglobalThis.__card = _linkAutoCard', ctx)
      card = vm.runInContext('__card', ctx)
    } catch (e) {
      check('D4 真跑：_linkAutoCard 能加载', false, e.message)
    }
    if (card) {
      const GOOD = '![封面 #480px #300px](https://pic.example.com/a.jpg)'
      const BADCOVER = '![封面](https://pic.example.com/a.jpg)'     // 缺显式尺寸
      const URL = 'https://www.bilibili.com/video/BV1yi7rzDEWc'
      const PLAT = { name: 'B站', icon: '📺' }
      const o1 = card({ title: '猫和老鼠', description: '简介(a)', url: URL, siteName: 'B站' }, PLAT, GOOD, '')
      const o2 = card({ title: '', description: '', url: URL, siteName: 'x.com' }, null, '', '该站点未提供摘要信息')
      const o3 = card({ title: 't', description: '', url: '', siteName: 's' }, null, '', '')
      const o4 = card({ title: 't', description: '', url: '/rel/a', siteName: 's' }, null, '', '')
      const o5 = card({ title: 'a[b](c)_d', description: '', url: URL, siteName: 's' }, null, BADCOVER, '')
      const btn = (o) => ((((o || {}).keyboard || {}).content || {}).rows || [{}])[0].buttons[0] || {}
      const cases = [
        { n: '① 有封面 → 正文含「带显式尺寸」的图片片段', got: o1.markdown.content.indexOf(GOOD) >= 0, want: true },
        { n: '① 正文**不含**裸 URL（核心回归点）', got: /https?:\/\//.test(o1.markdown.content.replace(GOOD, '')), want: false },
        { n: '① 平台名与标题进正文', got: o1.markdown.content.indexOf('B站') >= 0 && o1.markdown.content.indexOf('猫和老鼠') >= 0, want: true },
        { n: '① 按钮 action.type=0', got: btn(o1).action.type, want: 0 },
        { n: '① 按钮 data=链接（点了真能打开）', got: btn(o1).action.data, want: URL },
        { n: '② 无 OG 时如实说明进正文（不填假摘要）', got: o2.markdown.content.indexOf('该站点未提供摘要信息') >= 0, want: true },
        { n: '② 无平台 → 退化成 🔗 + siteName', got: o2.markdown.content.indexOf('🔗') >= 0, want: true },
        { n: '③ 空 URL → 不挂键盘（绝不死按钮）', got: o3.keyboard, want: null },
        { n: '④ 相对地址 → 不挂键盘', got: o4.keyboard, want: null },
        { n: '⑤ 封面缺显式尺寸 → 被 _imgMdOk 丢弃（宁无图不残缺）', got: o5.markdown.content.indexOf('!['), want: -1 },
        { n: '⑥ markdown 元字符被收口（[ ] ( ) _ → 空格）', got: o5.markdown.content.indexOf('[b]') < 0, want: true }
      ]
      const bad = cases.filter(c => c.got !== c.want)
        .map(c => c.n + ' → 得 ' + JSON.stringify(c.got) + '（期望 ' + JSON.stringify(c.want) + '）')
      check('D5 vm 真跑 `_linkAutoCard`（' + cases.length + ' 例）', bad.length === 0, bad.join(' | '))
    }
  }
}

/* ── E. 频控闸门 ── */
check(
  'E1 闸门只统计 `auto: true` 的自动解析流水（手动「测试解析」不得占用额度）',
  /where\(\{ groupId, auto: true, createdAt: _\.gte\(/.test(gsGuard),
  '不过滤 auto ⇒ 管理员在小程序里点几次测试解析，群内自动解析就再也发不出去了'
)
check(
  'E2 三道闸门齐全：24h 上限 / 同链接去重 / 同群冷却',
  /rows\.length >= cap/.test(gsGuard) && /dedupeMs > 0 && url/.test(gsGuard) && /cooldownMs > 0 && rows\.length/.test(gsGuard),
  '缺任一 ⇒ 一条热帖被反复转发就会连发刷屏'
)
check(
  'E3 🚨 被闸门跳过时**不写流水**（否则冷却窗口被无限延长，第一次命中后永远冷却中）',
  !/\.add\(\{/.test(gsGuard) && !/safeAdd/.test(gsGuard) && !/linkAutoRecord\(/.test(gsGuard) &&
    !/createCollection/.test(gsGuard),
  '闸门里写流水 ⇒ 功能静默失效且没有任何报错（变异测试 M7 已验证：只查 .add( 会漏掉 linkAutoRecord）'
)
check(
  'E4 闸门读流水失败 ⇒ 宁可不发也不刷屏，且**留痕**（不许静默当 0 条放行）',
  /console\.error\('\[linkAuto\] 读取解析流水失败/.test(gsGuard) &&
    /return ok\(\{ skip: true, reason: '频控检查失败，本次未自动回复' \}\)/.test(gsGuard),
  '查不到就放行 ⇒ 闸门失效期间可能刷屏；查不到还静默放行 ⇒ 线上无法定位'
)
check(
  'E5 流水落库带 `auto: true` + url + botAppId + reason（供闸门判定与事后对账）',
  /auto: true, createdAt: new Date\(\)/.test(gsRecord) && /url: String\(url \|\| ''\)\.slice\(0, 500\)/.test(gsRecord) &&
    /botAppId: String\(botAppId \|\| ''\)/.test(gsRecord) && /reason: String\(reason \|\| ''\)\.slice\(0, 200\)/.test(gsRecord),
  '缺 url ⇒ 同链接去重失效；缺 botAppId ⇒ 多机器人场景无法归因'
)

/* ── F. 失败如实上报 ── */
check(
  'F1 🚨 发送超时按「可能已发出」处理，用 `e.__timeout` 标记判断（**禁**字符串匹配 timeout）',
  /const isTimeout = !!\(e && e\.__timeout\)/.test(apiH) && !/indexOf\('timeout'\)|includes\('timeout'\)/.test(apiH),
  '字符串匹配会把平台返回里的 timeout 字样误判成「已发出」，也会漏掉真正的超时'
)
check(
  'F2 失败原因不许被吞：catch 里既 console.warn 又落流水',
  /console\.warn\('\[linkAuto\] ' \+ why/.test(apiH) &&
    (apiH.match(/linkAutoRecord\(\{/g) || []).length >= 3,
  '只 catch 不记录 ⇒ 线上「为什么没解析」永远查不到'
)
check(
  'F3 解析未通过过滤（黑白名单）也落流水，reason 用服务端给的原文',
  /reason: d\.reason \|\| '未通过过滤'/.test(apiH),
  '被拦截却不留痕 ⇒ 管理员以为功能坏了'
)

/* ── G 组：订阅中心 → 链接解析 的跳转入口（2026-10-06）──
   核心风险不是「入口没了」，而是**带了 groupId 却被目标页静默丢弃** ——
   这是 tasks 页已经踩过的坑（看起来带了上下文、实际没生效，且没有任何报错）。 */
const LINK_PAGE = '/pages/admin/linkparser/index/index'

check(
  'G1 订阅中心 wxml 里有「链接解析」入口，且指向 linkparser 页',
  /bindtap="goLinkParser"/.test(subWxml) && subWxml.indexOf('链接解析') >= 0,
  '入口缺失 ⇒ 用户只能在群工具里翻，反馈「升级了却看不到新内容」'
)

// G2/G3/G4 挂在真正持有 URL 拼装的 goLinkParser 方法体上（薄封装不算）
const gLinkBody = (() => {
  const m = /goLinkParser\s*\(\s*\)\s*\{[\s\S]*?\n  \}/.exec(norm(subJs))
  return m ? m[0] : ''
})()

check(
  'G2 订阅中心 js 定义了 goLinkParser 且跳转到 linkparser 页（绝对路径）',
  // 🚨 必须带**右边界**：用 indexOf 的话 `.../index/indexX` 也含 `.../index/index` 子串
  //    ⇒ 路径写错照样判绿（M11 实测假绿，已收紧为以引号/问号收尾）。
  !!gLinkBody && /\/pages\/admin\/linkparser\/index\/index(?:'|"|\?)/.test(gLinkBody) &&
  gLinkBody.indexOf('wx.navigateTo') >= 0,
  'linkparser 在 admin 分包 ⇒ 必须绝对路径；相对路径跳不过去且不报错'
)

check(
  'G3 🚨 只有目标是**群**时才带 groupId（频道没有「链接解析」这个概念）',
  /tg\.type === 'group'/.test(gLinkBody),
  '频道目标也带群参数 ⇒ 目标页命中不到，表现为「跳过去却是另一个群」'
)

check(
  'G4 🚨 groupId 走 encodeURIComponent（group_openid 含特殊字符）',
  /encodeURIComponent\(tg\.id\)/.test(gLinkBody) || /encodeURIComponent\(\s*tg\.id\s*\)/.test(gLinkBody),
  'id 未编码 ⇒ URL 参数被截断，跳过去静默回落第一个群'
)

check(
  'G5 🚨🚨 linkparser 页 onLoad **真的读** options.groupId（否则参数被静默丢弃）',
  /onLoad\s*\(\s*options\s*\)/.test(miniSrc) && /options\.groupId/.test(miniSrc),
  '带过去却没人接 ⇒ 「看起来带了上下文、实际没生效」（tasks 页同款坑，无任何报错）'
)

const gLoadGroups = (() => {
  const m = /loadGroups\s*\(\s*\)\s*\{[\s\S]*?\n  \}/.exec(norm(miniSrc))
  return m ? m[0] : ''
})()

check(
  'G6 🚨🚨 loadGroups 用 _preferGroupId 命中选群，没命中回落第一个（不报错）',
  /_preferGroupId/.test(gLoadGroups) && /hit >= 0/.test(gLoadGroups) && /let idx = 0/.test(gLoadGroups),
  '读到了参数却不用 ⇒ 跳过去还是第一个群，跟没带一样'
)

/* ── H 组：默认白名单（2026-10-06）──
   坑的形状：默认 mode='whitelist' 而 whitelistDomains 默认是 [] ⇒ `_linkDomainInList`
   恒 false ⇒ 所有链接一律被拦，且失败路径是**静默不回、不占消息位、不报错**
   ⇒ 管理员开了开关却完全没反应，没有任何自查线索。 */
const gsN = norm(gsSrc)
const wlSeg = (() => {
  const a = gsN.indexOf('const LINK_PLATFORMS = {')
  const b = gsN.indexOf(')).sort()', a)
  return (a >= 0 && b > a) ? gsN.slice(a, b + ')).sort()'.length) : ''
})()
let CLOUD_WL = []
try {
  const ctx = {}
  vm.runInNewContext(wlSeg + '\n;__out = LINK_DEFAULT_WHITELIST;', ctx)
  CLOUD_WL = Array.isArray(ctx.__out) ? ctx.__out : []
} catch (e) { CLOUD_WL = [] }

let MINI_WL = []
try {
  const a = norm(miniSrc).indexOf('const DEFAULT_WHITELIST = [')
  const b = norm(miniSrc).indexOf(']', a)
  const seg = (a >= 0 && b > a) ? norm(miniSrc).slice(a, b + 1) : ''
  const ctx = {}
  vm.runInNewContext(seg + '\n;__out = DEFAULT_WHITELIST;', ctx)
  MINI_WL = Array.isArray(ctx.__out) ? ctx.__out : []
} catch (e) { MINI_WL = [] }

check(
  'H1 云端默认白名单由 LINK_PLATFORMS 推导（单一真源，禁另抄一份）',
  wlSeg.indexOf('const LINK_DEFAULT_WHITELIST') >= 0 && wlSeg.indexOf('LINK_PLATFORMS') >= 0 && CLOUD_WL.length > 0,
  '写死一份 ⇒ 平台表增删后两边慢慢不一致（本项目「两份副本必出错」的老坑）'
)

check(
  'H2 🚨 云端 LINK_CFG_DEFAULTS.whitelistDomains 非空（空 ⇒ 白名单模式全拦）',
  CLOUD_WL.length > 0 && /whitelistDomains: LINK_DEFAULT_WHITELIST\.slice\(\)/.test(gsN),
  '默认空名单 ⇒ 开了「群内自动解析」也毫无反应，且不报错'
)

check(
  'H3 🚨🚨 小程序 DEFAULT_WHITELIST 与云端**逐字一致**（保存会整份写回云端）',
  MINI_WL.length > 0 && CLOUD_WL.length === MINI_WL.length &&
  [...CLOUD_WL].sort().join('|') === [...MINI_WL].sort().join('|'),
  '两端不一致 ⇒ 用户改个开关再保存，云端默认名单被覆盖成小程序那份'
)

check(
  'H4 🚨 小程序 CFG_DEFAULTS.whitelistDomains 用 DEFAULT_WHITELIST，不是 []',
  /whitelistDomains: DEFAULT_WHITELIST\.slice\(\)/.test(norm(miniSrc)),
  '留 [] ⇒ 保存时把云端默认名单清掉，功能静默失效'
)

check(
  'H5 🚨 白名单模式判定时**空名单回落平台表**（否则存量配置永远不生效）',
  /LINK_DEFAULT_WHITELIST/.test(fnBody(gsN, 'linkParse')) &&
  /cfg\.whitelistDomains\.length/.test(fnBody(gsN, 'linkParse')),
  '默认值改动管不到已存记录 ⇒ 存量群仍是 []，不回落它们就一直没反应'
)

check(
  'H6 小程序 blacklistDomains 默认非空（保存会覆盖云端那份）',
  /blacklistDomains: \[[^\]]+\]/.test(norm(miniSrc)),
  '小程序留 [] ⇒ 保存时把云端的短链黑名单清掉'
)

/* ── I 组：前端加载时的空名单回落（所见必须＝所判） ── */
const miniLoad = (norm(miniSrc).match(/async loadConfig\(\)[\s\S]*?\n  \},/) || [''])[0]

check(
  'I1 🚨 前端 loadConfig 白名单**空 ⇒ 回落 DEFAULT_WHITELIST**（与云端判定同口径）',
  /cfg\.whitelistDomains\s*=\s*\(?Array\.isArray\(cfg\.whitelistDomains\)\s*&&\s*cfg\.whitelistDomains\.length\)?[\s\S]{0,120}?DEFAULT_WHITELIST\.slice\(\)/.test(miniLoad),
  '存量配置 whitelistDomains=[] ⇒ 界面显示空名单但实际在放行 ⇒ 管理员以为功能坏了'
)

check(
  'I2 🚨 回落挂在 **loadConfig 里**（真正持有该赋值的地方），不是 data/CFG_DEFAULTS',
  miniLoad.indexOf('cfg.whitelistDomains =') >= 0,
  '只改 CFG_DEFAULTS ⇒ 存量配置加载后仍是空，界面继续说谎'
)

check(
  'I3 黑名单**不回落**（空黑名单＝不拦任何，是合法语义）',
  /cfg\.blacklistDomains\s*=\s*Array\.isArray\(cfg\.blacklistDomains\)\s*\?\s*cfg\.blacklistDomains\s*:\s*\[\]/.test(miniLoad),
  '黑名单也回落 ⇒ 管理员清空的黑名单被悄悄填回，等于替用户做决定'
)

/* ── 输出 ── */
let failed = 0
console.log('══════ 守卫：🔗 群内自动解析（入站只转交 / 服务端判权 / 默认关闭 / 按键推送）══════')
for (const c of checks) {
  console.log('  ' + (c.ok ? '✅' : '❌') + ' ' + c.name + (c.ok ? '' : '\n       ↳ ' + c.detail))
  if (!c.ok) failed++
}
console.log('')
if (failed) {
  console.log('❌ ' + failed + ' 项未通过（自动解析链路 / 频控闸门 / 卡片契约）')
  process.exit(1)
}
console.log('✅ 全部 ' + checks.length + ' 项通过')
process.exit(0)
