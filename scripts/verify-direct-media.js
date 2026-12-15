/**
 * 守卫：📎 指定媒体（direct 源）契约 —— 2026-09-30
 * ────────────────────────────────────────────────────────────────────────
 * 用户诉求：「为QQ频道实现定时自动发送消息的功能，并支持设置内置播放内容
 *           （如语音、音乐或指定媒体）」→ 选定「直接填媒体链接」。
 *
 * 现状背景（先看清，否则会以为这套要新写）：
 *   · 定时推送 + 频道目标**本来就有**（scheduler 每分钟匹配 时:分+周几 → api task/build → 三路投递）；
 *   · 缺的只是「我就要定时发这一个音频/视频/图片」——song 只能按歌名搜、webSearch 只能按关键词搜。
 *   故本次只**新增一个内容源**，不动定时规则与投递链路。
 *
 * 锁死的契约（任何一条断了都会「保存成功但发空 / 发错 / 到点静默失败」）：
 *   A. 白名单三层同口径：TASK_SRC_TYPES（云端）↔ _normTaskSource/_taskSourceOf（读写两侧）↔
 *      前端 daily-modules.js。少一层 ⇒ 源被归一成 text ⇒ 任务静默发空内容。
 *   B. 写入侧只收 **https 直链**，非法即**明确报错**（宁可不入库，也不让任务天天到点失败）；
 *      读侧**绝不回落成 text**（回落 = 空正文 = 最难查的失败）。
 *   C. 只有一处降级：**视频非 mp4** → 链接卡（封面+原因+「▶ 打开视频」按钮，正文无裸 URL）；
 *      图片 / 音频**不降级**（官方对 1/3 型无「仅某种格式」约束，凭空降级会把能发的变成链接）。
 *   D. file_type 只取 1/2/3 —— **绝不出现 4**（内容推送链路禁用 fileType:4）。
 *   E. 目标上限 = 10（与其它非文本源同口径，不跟着 song 的 3 走）。
 *   F. vm 真跑 `_taskBuildDirect`：6 个用例，断言「能发的真发、不能发的如实降级、非法链接明确报错」。
 *
 * 运行：node scripts/verify-direct-media.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const read = (p) => fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''

const apiSrc = read(P('cloudfunctions', 'qq-bot-api', 'index.js'))
const modSrc = read(P('miniprogram', 'data', 'daily-modules.js'))
const pageJs = read(P('miniprogram', 'pages', 'subscribe', 'push', 'index.js')) // 2026-10-08：_buildPushSource / _pushEditMissing / _taskRow 已随「定时内容推送」抽离到 push 子页
const pageWxml = read(P('miniprogram', 'pages', 'subscribe', 'push', 'index.wxml'))
const tasksJs = read(P('miniprogram', 'pages', 'tasks', 'tasks.js'))

const checks = []
const check = (name, cond, detail) => checks.push({ name, ok: !!cond, detail: detail || '' })

// 🚨 先归一化行尾：api 是 CRLF，按 `\n}` 截断会永远匹配不到（守卫自己先崩）
const norm = (s) => String(s || '').replace(/\r\n/g, '\n')

// 顶层 `function NAME(` / `async function NAME(` 整段（用行首 `}` 收尾，避开正则字面量里的花括号）
function extractFn(src, name) {
  const re = new RegExp('(?:^|\\n)((?:async\\s+)?function\\s+' + name + '\\s*\\()')
  const m = re.exec(src)
  if (!m) return ''
  const start = m.index + (m[0].startsWith('\n') ? 1 : 0)
  const close = src.indexOf('\n}', start)
  if (close < 0) return ''
  return src.slice(start, close + 2)
}
function extractStrArray(src, name) {
  const re = new RegExp('^(?:const|let|var)\\s+' + name + '\\s*=\\s*\\[([\\s\\S]*?)\\]', 'm')
  const m = re.exec(src)
  if (!m) return null
  return (m[1].match(/'([^']*)'/g) || []).map(s => s.replace(/'/g, ''))
}
function extractLineConst(src, name) {
  const re = new RegExp('^(?:const|let|var)\\s+' + name + '\\s*=.*$', 'm')
  const m = re.exec(src)
  return m ? m[0] : null
}

/* ════════════════════════════════════════════════════
 * A. 白名单三层同口径
 * ════════════════════════════════════════════════════ */
const types = extractStrArray(apiSrc, 'TASK_SRC_TYPES')
const normBody = extractFn(norm(apiSrc), '_normTaskSource')
const srcOfBody = extractFn(norm(apiSrc), '_taskSourceOf')
const buildBody = extractFn(norm(apiSrc), '_taskBuildContent')

check('A1 云端 TASK_SRC_TYPES 含 direct（不改动既有 7 个源）',
  !!types && types.indexOf('direct') >= 0
  && ['text', 'dailyReport', 'song', 'news', 'wechatMp', 'post', 'webSearch'].every(k => types.indexOf(k) >= 0),
  '实际：' + JSON.stringify(types))
check('A2 写入侧 _normTaskSource 有 direct 分支', normBody.indexOf("'direct'") >= 0, '提取失败或分支缺失')
check('A3 读取侧 _taskSourceOf 有 direct 分支（三层同口径，缺一层即静默漂移）',
  srcOfBody.indexOf("'direct'") >= 0, '提取失败或分支缺失')
check('A4 构建侧 _taskBuildContent 分派到 _taskBuildDirect',
  buildBody.indexOf("src.type === 'direct'") >= 0 && buildBody.indexOf('_taskBuildDirect(src)') >= 0)
check('A5 前端 daily-modules 定义了 direct 源（advanced 才会出现在订阅中心）',
  /key:\s*'direct'[\s\S]{0,140}?advanced:\s*true/.test(modSrc), '未定义或漏了 advanced:true')
check('A6 前端三种媒体类型与云端 TASK_WEB_TYPES 同口径',
  ['image', 'video', 'audio'].every(k => extractStrArray(apiSrc, 'TASK_WEB_TYPES').indexOf(k) >= 0)
  && ['image', 'video', 'audio'].every(k => new RegExp("key:\\s*'" + k + "'").test(modSrc)))

/* ════════════════════════════════════════════════════
 * B. 写入侧收口 / 读侧不撒谎
 * ════════════════════════════════════════════════════ */
// 🚨 与 F2 同理：**不用正则字面量**去匹配源码里的 `/^https:\/\//i`（反斜杠要再转义一层，
//    极易写成重复 flag 而 SyntaxError）。改用字符串包含 —— 源文件里真实存在的就是 `^https:\/\/`。
check('B1 写入侧只收 https 直链，非法即明确报错（不放进库）',
  normBody.indexOf('^https:\\/\\/') >= 0 && normBody.indexOf('媒体链接必须是 https 直链') >= 0,
  '放行 http ⇒ 任务天天到点失败，用户还找不到原因')
check('B2 读侧 direct 分支**不回落成 text**（回落 = 空正文 = 最难查的失败）',
  /if\s*\(src && src\.type === 'direct'\)[\s\S]{0,400}?type: 'direct'/.test(srcOfBody),
  '读侧回落后会得到一条空正文，任务「成功」但什么都没发')
check('B3 构建侧对非法链接**明确失败**（error 非空，不静默发空）',
  /error: '媒体链接无效/.test(extractFn(norm(apiSrc), '_taskBuildDirect')))

/* ════════════════════════════════════════════════════
 * C. 只有一处降级：视频非 mp4
 * ════════════════════════════════════════════════════ */
const directBody = extractFn(norm(apiSrc), '_taskBuildDirect')
const extBody = extractFn(norm(apiSrc), '_urlExtOf')
const ftBody = extractFn(norm(apiSrc), '_directFileType')

check('C0 关键函数均可提取（提取数>0，防「对着空串静默为真」）',
  !!directBody && directBody.length > 500 && !!extBody && !!ftBody,
  'direct=' + directBody.length + ' ext=' + extBody.length + ' ft=' + ftBody.length)
check('C1 降级判据是「视频 且 扩展名已知 且 不是 mp4」',
  /if\s*\(ft === 2 && ext && ext !== 'mp4'\)/.test(directBody),
  '认不出扩展名也硬拦会误伤 CDN 签名直链；不判 ext 会让 QQ 返 850019')
check('C2 扩展名必须先剥 query / hash（直链普遍带 ?sign=…，按行尾匹配会得到空串）',
  /split\('#'\)\[0\]\.split\('\?'\)\[0\]/.test(extBody),
  '_urlExtOf 没剥 query ⇒ 所有按格式的判断全部失效')
check('C3 降级分支用链接卡（正文无裸 URL）+ 保留纯文本兜底链接',
  /_webVideoLinkCard\(/.test(directBody) && /'▶️ ' \+ url/.test(directBody),
  '卡片失败 / 频道 / 老调用点必须还能拿到链接')
check('C4 降级文案如实说明原因（不许把「发不了」说成「已发」）',
  /只有 mp4 能发成可播放的媒体/.test(directBody))
check('D1 file_type 只取 1/2/3，**绝不出现 4**（内容推送链路禁用 fileType:4）',
  /return kind === 'video' \? 2 : \(kind === 'audio' \? 3 : 1\)/.test(ftBody)
  && !/fileType:\s*4/.test(directBody),
  '出 4 会走文件卡片；内容推送链路明确禁用')
check('E1 目标上限与其它非文本源同口径（10，不跟着 song 的 3 走）',
  /src\.type === 'song' \? TASK_SONG_MAX_GROUPS : TASK_DAILY_MAX_GROUPS/.test(apiSrc)
  && /const TASK_DAILY_MAX_GROUPS = 10/.test(apiSrc))

/* ════════════════════════════════════════════════════
 * F. 前端页面接线
 * ════════════════════════════════════════════════════ */
function extractMethod(src, name) {
  const re = new RegExp('\\n\\s{2}(?:async\\s+)?' + name + '\\s*\\([^)]*\\)\\s*\\{')
  const m = re.exec(src)
  if (!m) return ''
  const start = m.index + 1
  const close = src.indexOf('\n  }', start)
  if (close < 0) return ''
  return src.slice(start, close + 4)
}
const bpSrc = extractMethod(pageJs, '_buildPushSource')
const emSrc = extractMethod(pageJs, '_pushEditMissing')
check('F0 页面方法可提取（提取失败必须判失败，防「空集合假通过」）',
  !!bpSrc && bpSrc.length > 400 && !!emSrc, 'bp=' + bpSrc.length + ' em=' + emSrc.length)
check('F1 _buildPushSource 的 direct 分支只发云端认识的字段（url / kind / intro）',
  /d\.pushSource === 'direct'/.test(bpSrc)
  && /type: 'direct', url:/.test(bpSrc) && /kind:/.test(bpSrc)
  && !/picks/.test(bpSrc.slice(bpSrc.indexOf("d.pushSource === 'direct'")))
    , '多发字段会被云端静默丢弃（用户填了却不生效）')
// 🚨 这里**不能用正则字面量**去匹配源码里的 `/^https:\/\//i`：反斜杠要再转义一层，
//    写成 `/^https:\\/\\//i` 会被解析成「重复 flag」而直接 SyntaxError（守卫自己先崩，一条断言都跑不了）。
//    改用字符串包含判断 —— 源文件里真实存在的那串字符就是 `^https:\/\/`。
check('F2 前端提交前校验 https —— 与云端收口条件一致（不放到云端才拒）',
  emSrc.indexOf('^https:\\/\\/') >= 0 && emSrc.indexOf('媒体直链必须是 https') >= 0)
check('F3 页面有 direct 专属参数区（类型三选一 + 链接输入框）',
  /pushSource === 'direct'/.test(pageWxml)
  && /pushSourceDef\.keywordPlaceholder/.test(pageWxml)
  && /onPushWebType/.test(pageWxml))
check('F4 预览里说清频道形态（图片原生 / 音视频封面卡+链接）',
  /d\.pushSource === 'direct'/.test(extractMethod(pageJs, '_previewChanText'))
  && /原生展示/.test(extractMethod(pageJs, '_previewChanText')))
check('F5 编辑回填：把已存任务的 url / kind 还原进面板',
  /src\.type === 'direct'/.test(pageJs) && /set\.pushKeyword = src\.url/.test(pageJs))

// F6 列表摘要必须能**区分两条不同链接**的任务：只写「📎 指定媒体」的话，
//    「音频 A」和「音频 B」在列表里长得一模一样，用户没法核对到点会发哪一条。
//    ⚠️ 订阅中心页不能用云端 content —— 那是 legacyContent，刻意不含裸链接（会原样当群消息兜底发出去）。
const sumBody = extractFn(norm(tasksJs), 'advancedSourceSummary')
const rowBody = extractMethod(pageJs, '_taskRow')
check('F6 tasks 页摘要为 direct 出「类型 + 链接」（可区分不同链接的任务）',
  /src\.type === 'direct'/.test(sumBody) && /src\.url/.test(sumBody),
  '提取失败或漏了 direct 分支')
check('F6b 订阅中心页任务行同样给 direct 出「类型 + 链接」',
  /src\.type === 'direct'/.test(rowBody) && /src\.url/.test(rowBody),
  '提取失败或漏了 direct 分支')

/* ════════════════════════════════════════════════════
 * G. vm 真跑 _taskBuildDirect
 * ════════════════════════════════════════════════════ */
// 🚨 _taskBuildDirect 声明为 **async** ⇒ 整个真跑块必须放进 async IIFE 里 await，
//    否则 `build(...)` 拿到的是 Promise：`.media` / `.text` / `.card` 恒 undefined，
//    断言里第一次 `.indexOf` 就 TypeError 崩掉守卫（**零断言输出**，看起来像语法错）。
;(async () => {
{
  const parts = [
    extractLineConst(apiSrc, 'TASK_WEB_TYPES'),
    extractLineConst(apiSrc, 'TASK_DIRECT_HEADLINE'),
    extractFn(norm(apiSrc), '_urlExtOf'),
    extractFn(norm(apiSrc), '_taskDirectKindOf'),
    ftBody,
    extractFn(norm(apiSrc), '_imgMdOk'),
    extractFn(norm(apiSrc), '_subMdSafe'),
    extractFn(norm(apiSrc), '_webVideoLinkCard'),
    directBody,
  ]
  const missing = parts.map((p, i) => p ? '' : String(i)).filter(Boolean)
  check('G0 真跑前置：9 段源码全部提取到', missing.length === 0, '缺失下标：' + missing.join(','))
  if (!missing.length) {
    let build = null
    // 🚨 ctx 必须声明在 try **之外**：用例表里的 `vm.runInContext('__kind(...)', ctx)`
    //    在 try 之后执行，块级 `let ctx` 到不了那里（ReferenceError ⇒ 零断言输出）。
    let ctx = null
    try {
      try { ctx = vm.createContext({}) } catch (_) { ctx = vm.createContext() }
      vm.runInContext(parts.join('\n')
        + '\nglobalThis.__b = _taskBuildDirect\n'
        + 'globalThis.__ft = _directFileType\n'
        + 'globalThis.__kind = _taskDirectKindOf', ctx)
      build = vm.runInContext('__b', ctx)
    } catch (e) {
      check('G1 真跑：沙箱能加载', false, e.message)
    }
    if (build) {
      const U = (s) => s
      const IMG = U('https://cdn.example.com/a.jpg')
      const MP4 = U('https://cdn.example.com/v.mp4')
      const AVI = U('https://cdn.example.com/v.avi')
      const NOEXT = U('https://cdn.example.com/stream')
      const AUD = U('https://cdn.example.com/song.mp3')
      const HTTP = U('http://cdn.example.com/a.jpg')
      const oImg = await build({ url: IMG, kind: 'image', intro: '早安' })
      const oMp4 = await build({ url: MP4, kind: 'video', intro: '' })
      const oAvi = await build({ url: AVI, kind: 'video', intro: '看看' })
      const oNoExt = await build({ url: NOEXT, kind: 'video', intro: '' })
      const oAud = await build({ url: AUD, kind: 'audio', intro: '' })
      const oHttp = await build({ url: HTTP, kind: 'image', intro: '' })
      const btn = (o) => ((((o || {}).card || {}).keyboard || {}).content || {}).rows || [{}]
      const btn0 = (o) => ((btn(o)[0] || {}).buttons || [{}])[0] || {}
      const cases = [
        { n: '① 图片：直发富媒体（fileType=1），不降级成卡片',
          got: (oImg.media && oImg.media.fileType) + '|' + (oImg.card === null), want: '1|true' },
        { n: '① 图片：正文含标题与附言、**不含**裸链接兜底',
          got: (oImg.text.indexOf('指定媒体') >= 0 && oImg.text.indexOf('💌 早安') >= 0 && oImg.text.indexOf('▶️') < 0), want: true },
        { n: '② 视频 mp4：直发富媒体（fileType=2）', got: oMp4.media && oMp4.media.fileType, want: 2 },
        { n: '③ 视频 .avi：不直发，降级为链接卡', got: (oAvi.media === null) + '|' + !!(oAvi.card && oAvi.card.markdown), want: 'true|true' },
        { n: '③ 卡片正文**不含**裸 URL（核心回归点）',
          got: oAvi.card.markdown.content.indexOf('cdn.example.com'), want: -1 },
        { n: '③ 卡片按钮是 type:0 跳转按钮且 data=链接（点了真能打开）',
          got: btn0(oAvi).action.type + '|' + btn0(oAvi).action.data, want: '0|' + AVI },
        { n: '③ 纯文本兜底仍保留链接（卡片失败 / 频道还得能用）',
          got: oAvi.text.indexOf('▶️ ' + AVI) >= 0, want: true },
        { n: '③ 降级原因如实写在正文里',
          got: /\.avi/.test(oAvi.card.markdown.content) && /只有 mp4/.test(oAvi.card.markdown.content), want: true },
        { n: '④ 无扩展名的视频**不硬拦**（认不出 ≠ 不是 mp4）', got: oNoExt.media && oNoExt.media.fileType, want: 2 },
        { n: '⑤ 音频：直发富媒体（fileType=3，群里走语音条）', got: oAud.media && oAud.media.fileType, want: 3 },
        { n: '⑥ http 链接：明确失败（不静默发空）',
          got: (oHttp.error ? 'err' : '') + '|' + (oHttp.media === null) + '|' + (oHttp.text === ''), want: 'err|true|true' },
        { n: '⑦ 没给 kind 时按扩展名兜底（.mp3 → audio）',
          got: vm.runInContext('__kind("https://x.com/a.mp3")', ctx), want: 'audio' },
        { n: '⑦ 兜底永不产出 fileType=4',
          got: ['image', 'video', 'audio', 'file', 'x', undefined]
            .map(k => vm.runInContext('__ft(' + JSON.stringify(k) + ')', ctx))
            .every(v => v === 1 || v === 2 || v === 3), want: true },
      ]
      const bad = cases.filter(c => c.got !== c.want)
        .map(c => c.n + ' → 得 ' + JSON.stringify(c.got) + '（期望 ' + JSON.stringify(c.want) + '）')
      check('G1 vm 真跑 _taskBuildDirect（' + cases.length + ' 例）', bad.length === 0, bad.join(' | '))
    }
  }
}

  /* ── 输出 ── */
  let failed = 0
  console.log('══════ 守卫：📎 指定媒体（direct 源）契约 ══════')
  for (const c of checks) {
    console.log('  ' + (c.ok ? '✅' : '❌') + ' ' + c.name + (c.ok ? '' : '\n       ↳ ' + c.detail))
    if (!c.ok) failed++
  }
  console.log('')
  if (failed) {
    console.log('❌ ' + failed + ' 项未通过（白名单失配 / 非法链接放行 / 降级撒谎 / 出现 fileType:4）')
    process.exit(1)
  }
  console.log('✅ 全部 ' + checks.length + ' 项通过')
  process.exit(0)
})().catch((e) => { console.error(e); process.exit(1) })
