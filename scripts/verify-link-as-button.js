/**
 * 守卫：🔗 链接一律「按键推送」（2026-09-30，用户三张截图反馈）
 * ────────────────────────────────────────────────────────────────────────
 * 现象（用户原话：「链接都使用按键方式来推送」「带图像」）：
 *
 *  ① 点新闻/公众号卡片的数字按钮后，回的详情里是**一长串百分号编码的裸 URL**：
 *       🔥 微博热搜：xxx
 *       🔎 点这里看该词条的微博讨论：
 *       https://s.weibo.com/weibo?q=%E5%BA%B7...   ← 又长又不像能点的东西
 *     ⇒ `_hotDetailReply`（webhook）必须改为 **{ content, keyboard }**：
 *        正文不放链接，链接走 `type:0` 跳转按钮（`_kbUrlBtn` / `_kbOneUrl`）。
 *
 *  ② 网上搜索·B站视频「超出内嵌播放上限，已改为给链接」时，回落成裸 URL：
 *       ▶️ https://www.bilibili.com/video/BV1...
 *     ⇒ `_taskBuildWebVideo`（api）的两个降级分支必须产出**链接卡**：
 *        封面图（markdown 内嵌，**必须显式尺寸**）+ 标题 + 如实说明 + 「▶ 打开视频」按钮。
 *
 *  ③ 用户给的参考形态（图3）：封面图 + 一个按钮 —— 即本项目 `_subCard` 的同款结构。
 *
 * 锁死的契约：
 *   A. webhook：`_kbOneUrl` 存在、URL 非法时不挂键盘；`_hotDetailReply` 两分支都返回键盘，
 *      且**每个 content 段内不含 http**（回归点：又把 URL 拼回正文）。
 *   B. api：`_webVideoLinkCard` 同步、只收已解析封面片段、正文不放 URL、按钮 type=0；
 *      `_webVideoCoverMd` 走 `_coverMd`（显式尺寸的唯一来源）。
 *   C. `_taskBuildWebVideo` 两个降级分支都产出 card；纯文本兜底仍保留链接
 *      （卡片失败 / 频道 / 老调用点必须还能用 —— 见 api `_subCard.plain` 同款取舍）。
 *   D. **vm 真跑** `_webVideoLinkCard`：断言正文无裸链、按钮 type=0、封面片段被 `_imgMdOk` 收口。
 *
 * 运行：node scripts/verify-link-as-button.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const read = (p) => fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''

const apiSrc = read(P('cloudfunctions', 'qq-bot-api', 'index.js'))
const whSrc = read(P('cloudfunctions', 'qq-bot-webhook', 'index.js'))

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
// 🚨 先归一化行尾：api 是 CRLF，按 `\n}` 截断会永远匹配不到（守卫自己先崩）
const norm = (s) => String(s || '').replace(/\r\n/g, '\n')

const whHot = fnBody(norm(whSrc), '_hotDetailReply')
const whKbOneUrl = fnBody(norm(whSrc), '_kbOneUrl')
const whKbUrlBtn = fnBody(norm(whSrc), '_kbUrlBtn')
const apiCard = fnBody(norm(apiSrc), '_webVideoLinkCard')
const apiCoverMd = fnBody(norm(apiSrc), '_webVideoCoverMd')
const apiVid = fnBody(norm(apiSrc), '_taskBuildWebVideo')
const apiImgMdOk = fnBody(norm(apiSrc), '_imgMdOk')
const apiSubMdSafe = fnBody(norm(apiSrc), '_subMdSafe')

const extracted = { whHot, whKbOneUrl, whKbUrlBtn, apiCard, apiCoverMd, apiVid, apiImgMdOk, apiSubMdSafe }
const missed = Object.keys(extracted).filter(k => !extracted[k])
check(
  '关键函数均可从源码提取（提取数>0，防假绿）',
  missed.length === 0 && whHot.length > 150 && apiCard.length > 400 && apiVid.length > 1500,
  '缺失：' + missed.join(', ') + '（改名/搬家后必须同步改守卫）'
)

/* ── A. webhook：链接走按钮，正文无裸 URL ── */
check(
  '`_kbOneUrl` 存在：返回「一行一个跳转按钮」的键盘；**URL 非法时不挂键盘**（不死按钮）',
  /if\s*\(!\s*\/\^https\?:\\\/\\\/\/i\.test\(u\)\s*\)\s*return null/.test(whKbOneUrl) &&
    /return\s*\{\s*content:\s*\{\s*rows:\s*\[\s*\{\s*buttons:\s*\[\s*_kbUrlBtn\(label,\s*u\)\s*\]\s*\}\s*\]\s*\}\s*\}/.test(whKbOneUrl),
  '半成品：URL 非法仍挂按钮 ⇒ 用户点了毫无反应'
)
check(
  '`_kbUrlBtn` 是 **type:0 跳转按钮**（点击直接打开链接，不把文本发回机器人）',
  /type:\s*0,/.test(whKbUrlBtn) && !/type:\s*2,/.test(whKbUrlBtn) &&
    // 2026-10-20 webhook 重构：`data: String(url)` 上移为 `const s = String(url)` + `data: s`
    // （语义等价：data 仍是字符串化后的 URL）⇒ 断言跟着改成新形状，意图不变：
    // data 必须是 URL 字符串，不能是未 stringify 的对象/undefined。
    /const s = String\(url\)/.test(whKbUrlBtn) && /data:\s*s,/.test(whKbUrlBtn),
  'type=2 是指令按钮（把 data 当消息发回）⇒ 点了不跳转，只多一条消息'
)
check(
  '`_hotDetailReply` 两个分支都返回对象并挂键盘（`_kbOneUrl` ×2）',
  (whHot.match(/_kbOneUrl\(/g) || []).length === 2 &&
    /keyboard:\s*_kbOneUrl\('🔗 打开微博讨论',\s*url\)/.test(whHot) &&
    /keyboard:\s*_kbOneUrl\('🔎 搜索相关文章',\s*url\)/.test(whHot),
  '只改一个分支 ⇒ 另一条（公众号/热搜）仍是裸链'
)
{
  // 🚨 核心回归点：每个 `content:` 到其后最近的 `keyboard:` 之间**不得出现 http**
  //    （URL 应只在 `const url = ...` 与 `_kbOneUrl(...)` 里出现）
  const leaks = []
  const re = /content:\s*([\s\S]*?)keyboard:/g
  let m, n = 0
  while ((m = re.exec(whHot))) { n++; if (/https?:\/\//.test(m[1])) leaks.push(m[1].slice(0, 60)) }
  check(
    '🚨 `_hotDetailReply` 的 content 段内不含裸 URL（' + n + ' 段检查）',
    n === 2 && leaks.length === 0,
    '把 URL 拼回正文 ⇒ 用户又看到一大串百分号编码（本次修复的正是它）：' + leaks.join(' | ')
  )
}
check(
  '公开入口页基址未变（与 api 跨副本一致：微博搜索 / 搜狗微信）',
  /'https:\/\/s\.weibo\.com\/weibo\?q='\s*\+\s*q/.test(whHot) &&
    /'https:\/\/weixin\.sogou\.com\/weixin\?type=2&query='\s*\+\s*q/.test(whHot),
  '换域名 = 与卡片里的来源页不一致'
)
check(
  '能力边界文案仍在（热搜词条无正文 / 微信无公开接口）—— 不许把「跳搜索页」吹成「读原文」',
  /热搜词条本身没有正文/.test(whHot) && /微信没有公开的文章列表接口/.test(whHot),
  '改形态不能顺手删掉如实说明'
)

/* ── B. api：视频链接卡 ── */
check(
  '`_webVideoLinkCard` 存在且**同步**、只收「已解析好的封面片段」',
  !!apiCard && !/async\s+function/.test(apiCard.slice(0, 40)) &&
    /_imgMdOk\(coverMd\)/.test(apiCard) && /_imgMdOk\(await\s+_coverMd\(/.test(apiCard) === false,
  '构造器变异步 ⇒ 守卫无法同步提取真跑（与 _subCard 同款约定）'
)
check(
  '链接卡按钮是 **action.type=0 跳转按钮**，标签「▶ 打开视频」',
  /action:\s*\{\s*type:\s*0,\s*permission:\s*\{\s*type:\s*2\s*\},\s*data:\s*u,/.test(apiCard) &&
    /label:\s*'▶ 打开视频'/.test(apiCard),
  'type=2 或标签写死错 ⇒ 点了不跳转/看不出是什么'
)
check(
  '**URL 非法 ⇒ keyboard=null**（不留死按钮）',
  /const keyboard = \/\^https\?:\\\/\\\/\/i\.test\(u\) \? \{[\s\S]*?\} : null/.test(apiCard),
  '无条件挂按钮 ⇒ 没有链接时用户点了毫无反应'
)
check(
  '卡片正文用 `_subMdSafe` 收口（标题里的 * _ [ ] ( ) 会破坏 markdown 语法）',
  /'\*\*' \+ _subMdSafe\(head\) \+ '\*\*'/.test(apiCard) && /_subMdSafe\(ns\[i\]\)/.test(apiCard),
  '不收口 ⇒ 标题含括号时整条发送失败'
)
check(
  '`_webVideoCoverMd` 走 `_coverMd` + `_imgMdOk`（显式尺寸的唯一来源；拿不到就返回空串走无图降级）',
  /await _coverMd\(c, '封面', 'bilibili'/.test(apiCoverMd) && /_imgMdOk\(/.test(apiCoverMd) &&
    /catch \(_\) \{ return '' \}/.test(apiCoverMd),
  'markdown 图片不带显式尺寸 ⇒ 手机端渲染成 0 尺寸、封面消失'
)
check(
  '`_taskBuildWebVideo` 两个降级分支都产出链接卡（`_webVideoLinkCard` ×2）',
  (apiVid.match(/_webVideoLinkCard\(/g) || []).length === 2 &&
    (apiVid.match(/await _webVideoCoverMd\(/g) || []).length === 2,
  '只改一个分支 ⇒ 另一条（无 bvid / 超软限）仍是裸链'
)
check(
  '纯文本兜底保留链接（卡片失败 / 频道 / 老调用点必须还能用）',
  /'▶️ ' \+ plain\.pageUrl/.test(apiVid) && /'▶️ ' \+ pageUrl/.test(apiVid),
  '兜底也去掉链接 ⇒ 卡片一失败用户就彻底拿不到视频（见 _subCard.plain 的同款取舍）'
)
check(
  '原有的诚实说明未丢（超软限 / 挑的那条取不到）',
  /已改为给链接/.test(apiVid) && /你挑的那条视频现在取不到了/.test(apiVid),
  '改形态不能顺手删掉如实降级说明'
)

/* ── C. vm 真跑 `_webVideoLinkCard` ── */
{
  const parts = [apiImgMdOk, apiSubMdSafe, apiCard]
  check('真跑前置：`_imgMdOk` / `_subMdSafe` / `_webVideoLinkCard` 全部提取到',
    parts.every(Boolean) && parts.every(p => p.length > 60), '提取失败')
  if (parts.every(Boolean)) {
    let card = null
    try {
      let ctx
      try { ctx = vm.createContext({}) } catch (_) { ctx = vm.createContext() }
      vm.runInContext(parts.join('\n') + '\nglobalThis.__card = _webVideoLinkCard', ctx)
      card = vm.runInContext('__card', ctx)
    } catch (e) {
      check('真跑：_webVideoLinkCard 能加载', false, e.message)
    }
    if (card) {
      const GOOD = '![封面 #480px #300px](https://i0.hdslb.com/bfs/archive/a.jpg)'
      const URL = 'https://www.bilibili.com/video/BV1yi7rzDEWc'
      const BADCOVER = '![封面](https://i0.hdslb.com/bfs/archive/a.jpg)'   // 缺显式尺寸
      const HEAD = '🔍 网上搜索 · 🎬 视频「猫和老鼠」'
      const o1 = card(HEAD, GOOD, URL, ['ℹ️ 该视频约 40MB，超出内嵌播放上限，已改为给链接'], '留言')
      const o2 = card(HEAD, '', URL, ['ℹ️ 只有观看页链接'], '')
      const o3 = card(HEAD, GOOD, '', ['ℹ️ 无链接'], '')
      const o4 = card(HEAD, GOOD, '/relative/a', ['ℹ️ 相对地址'], '')
      const o5 = card(HEAD, BADCOVER, URL, [], '')
      const o6 = card('a[b](c)_d*e', '', URL, [], '')

      const btn = (o) => ((((o || {}).keyboard || {}).content || {}).rows || [{}])[0].buttons[0] || {}
      const cases = [
        { n: '① 有封面 → 正文含「带显式尺寸」的图片片段', got: o1.markdown.content.indexOf(GOOD) >= 0, want: true },
        { n: '① 正文**不含**裸 URL（核心回归点）', got: o1.markdown.content.indexOf('bilibili.com') >= 0, want: false },
        { n: '① 按钮 action.type=0（跳转）', got: btn(o1).action.type, want: 0 },
        { n: '① 按钮 data=链接（点了真能打开）', got: btn(o1).action.data, want: URL },
        { n: '① 说明与留言都进正文（如实降级 + 用户留言不丢）',
          got: o1.markdown.content.indexOf('超出内嵌播放上限') >= 0 && o1.markdown.content.indexOf('💌 留言') >= 0, want: true },
        { n: '② 无封面 → 正文无图片片段（走无图降级，不产出残缺语法）',
          got: o2.markdown.content.indexOf('!['), want: -1 },
        { n: '② 无封面但仍有按钮', got: btn(o2).action.type, want: 0 },
        { n: '③ 空 URL → 不挂键盘（绝不死按钮）', got: o3.keyboard, want: null },
        { n: '④ 相对地址 → 不挂键盘', got: o4.keyboard, want: null },
        { n: '⑤ 图片片段缺显式尺寸 → 被 _imgMdOk 丢弃（宁无图不残缺）',
          got: o5.markdown.content.indexOf('!['), want: -1 },
        { n: '⑤ 丢弃坏封面后按钮仍在', got: btn(o5).action.type, want: 0 },
        { n: '⑥ 标题里的 markdown 元字符被收口（* _ [ ] ( ) → 空格）',
          got: /a b c d e/.test(o6.markdown.content) && o6.markdown.content.indexOf('[b]') < 0, want: true }
      ]
      const bad = cases.filter(c => c.got !== c.want)
        .map(c => c.n + ' → 得 ' + JSON.stringify(c.got) + '（期望 ' + JSON.stringify(c.want) + '）')
      check('vm 真跑 `_webVideoLinkCard`（' + cases.length + ' 例）', bad.length === 0, bad.join(' | '))
    }
  }
}

/* ── 输出 ── */
let failed = 0
console.log('══════ 守卫：链接一律「按键推送」（正文无裸 URL + 视频卡带封面）══════')
for (const c of checks) {
  console.log('  ' + (c.ok ? '✅' : '❌') + ' ' + c.name + (c.ok ? '' : '\n       ↳ ' + c.detail))
  if (!c.ok) failed++
}
console.log('')
if (failed) {
  console.log('❌ ' + failed + ' 项未通过（裸链接回流 / 按钮类型错 / 封面尺寸缺失）')
  process.exit(1)
}
console.log('✅ 全部 ' + checks.length + ' 项通过')
process.exit(0)
