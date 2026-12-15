'use strict'
/* eslint-disable no-console */
// scripts/verify-bili-video-inline.js
// 契约守卫：把「B 站视频 → QQ 官方富媒体内嵌播放」的链路锁死。
// 背景（2026-09-27 实测）：境内免登录条件下，**只有 B 站**能拿到「可被 QQ 服务端拉取」的 mp4 直链：
//   GET https://www.bilibili.com/ → buvid3（搜索接口准入）→ search/type?search_type=video →
//   view?bvid=（拿 cid）→ playurl?qn=16&fnval=0&platform=html5（拿真 mp4 直链 + size）。
//   该直链 Range 探测（无 Referer）返回 206 + video/mp4 + ftyp ⇒ QQ 可直接取。
// 官方契约：file_type=2 + mp4 ⇒ 群里「展示封面、可点击播放」；超 30MB 软限**静默降级为文件卡片**。
//
// 跑法：node scripts/verify-bili-video-inline.js
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')

let pass = 0, fail = 0
const failures = []
function ok(name, cond) {
  if (cond) { pass++ } else { fail++; failures.push(name); console.log('  ❌ ' + name) }
}
// ⚠️ 宿主是 CRLF（cloudfunctions/** 为 -text），跨行 \n 正则会全部落空 ⇒ 先归一到 LF 再匹配
function read(p) { return fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n') }
// 括号配平提取（从 openIdx 处的 '{' 开始）
function balanced(src, openIdx, o, c) {
  o = o || '{'; c = c || '}'
  let d = 0
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === o) d++
    else if (src[i] === c) { d--; if (d === 0) return src.slice(openIdx, i + 1) }
  }
  return src.slice(openIdx)
}
// 🚨 找「函数体」的左花括号不能直接 indexOf('{')：
//    参数默认值形如 `function f(a, opts = {})` 会把 `{}` 的 `{` 先暴露出来，
//    于是配平立刻在 `}` 收尾 → 提取出的函数体是空串（且静默，断言集体 FAIL 却看着像「代码没写」）。
//    正解：先配平跳过**参数括号**，再找其后的第一个 `{`。
function extractFn(src, name) {
  const m = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(').exec(src)
  if (!m) return ''
  const parenOpen = src.indexOf('(', m.index)
  const parenClose = balanced(src, parenOpen, '(', ')')
  const afterParen = src.indexOf('(', m.index) + parenClose.length
  const open = src.indexOf('{', afterParen)
  if (open < 0) return ''
  return src.slice(m.index, open) + balanced(src, open)
}
// 真跑纯函数（提取源码 → 参数注入 → 返回可调用函数）
function runFn(src, name, deps) {
  const body = extractFn(src, name)
  if (!body) throw new Error('未找到函数 ' + name)
  const keys = Object.keys(deps || {})
  const factory = new Function(keys.join(', '), 'return (' + body.replace(/^(async\s+)?function\s+/, 'function ') + ')')
  return factory.apply(null, keys.map(k => deps[k]))
}

console.log('\n================ B 站视频内嵌播放契约自检 ================\n')

const IDX = read('cloudfunctions/qq-bot-api/index.js')
const MEDIA_JS = read('miniprogram/pages/media/media.js')
const WXML = read('miniprogram/pages/media/media.wxml')
const WXSS = read('miniprogram/pages/media/media.wxss')
const QQ_API = read('cloudfunctions/qq-bot-api/qq_api.js')

// ───────── A. 发送侧：官方富媒体契约 ─────────
console.log('── A. 官方富媒体契约（file_type=2 / msg_type=7 / 软限 30MB）')
const biliFn = extractFn(IDX, 'handleMediaSendBiliVideo')
ok('A1 存在 handleMediaSendBiliVideo', !!biliFn)
ok('A1b 用 fileType: 2（视频）', /fileType:\s*2/.test(biliFn))
ok('A1c 走 qq.sendGroupMedia / sendC2CMedia', /qq\.sendGroupMedia/.test(biliFn) && /qq\.sendC2CMedia/.test(biliFn))
ok('A1d 按 targetType 二选一（不是只发群）', /targetType\s*===\s*'c2c'/.test(biliFn))
// msg_type=7 由 qq_api 内部保证（*With 版本 → /v2/groups/{gid}/messages，payload.msg_type 默认 7）
// 🚨 断言必须落在**真正的实现落点**（sendGroupMediaWith）上：
//    外层的 sendGroupMedia 只是「系统机器人凭证」的转发包装（2026-09-29 为对齐 scheduler 副本而抽出），
//    若仍断言外层函数体，一旦实现再搬家这条断言就会退化成「源码里随便有段类似代码」的假绿。
const sgm = extractFn(QQ_API, 'sendGroupMediaWith')
ok('A2 sendGroupMediaWith 以 msg_type 7 发送 media.file_info',
  /msg_type:\s*opts\.msgType\s*\|\|\s*7/.test(sgm) && /media:\s*\{\s*file_info/.test(sgm) && /\/v2\/groups\//.test(sgm))
// A2b 同一实现只能有一处：包装函数必须只转发，不得自己再拼一份 payload
ok('A2b sendGroupMedia 仅转发到 sendGroupMediaWith(apiRequest, …)（实现唯一）',
  /function sendGroupMedia\s*\([^)]*\)\s*\{\s*return sendGroupMediaWith\(apiRequest,/.test(extractFn(QQ_API, 'sendGroupMedia')))
// 软限必须取自常量表，不得硬编码 30MB
ok('A3 软限取自 MEDIA_SOFT_LIMIT[2]', /MEDIA_SOFT_LIMIT\[2\]/.test(biliFn))
ok('A3b 常量表里 video(2) = 30MB', /const MEDIA_SOFT_LIMIT\s*=\s*\{[^}]*2:\s*30\s*\*\s*1024\s*\*\s*1024/.test(IDX))
// 超软限 → file-card（官方静默降级的显式映射）
ok('A4 超软限 → effect=file-card', /play\.size\s*>\s*soft\s*\?\s*'file-card'\s*:\s*'inline'/.test(biliFn))
ok('A5 返回 effect / sizeMB / mp4Url（前端与排障要用）',
  /\beffect:\s*effect/.test(biliFn) && /sizeMB:/.test(biliFn) && /mp4Url:/.test(biliFn))
ok('A6 非法 bvid 前置拦截（400）', /未识别到 B 站视频/.test(biliFn))
ok('A7 缺目标前置拦截（400）', /缺少目标（targetOpenid）/.test(biliFn))
ok('A8 失败路径带官方错误码排障提示', /850026/.test(biliFn) && /850031/.test(biliFn) && /850019/.test(biliFn))
ok('A9 失败按「最终未送达」记 error 级', /console\.error\('\[MEDIA-BILI-FAIL\]/.test(biliFn))
ok('A10 成功路径记日志并含 size/effect', /\[MEDIA-BILI\][\s\S]{0,200}effect=/.test(biliFn))

// ───────── B. B 站取数端点（逐字） ─────────
console.log('── B. B 站取数端点与风控')
const cookieFn = extractFn(IDX, '_biliCookie')
const searchFn = extractFn(IDX, '_biliSearch')
const viewFn = extractFn(IDX, '_biliResolve')
const playFn = extractFn(IDX, '_biliPlayUrl')
const reqFn = extractFn(IDX, '_biliRequest')
ok('B1 首页取 buvid3（免登录）',
  /https:\/\/www\.bilibili\.com\//.test(IDX) && /setCookie/.test(reqFn) && /res\.headers\['set-cookie'\]/.test(reqFn))
ok('B1b cookie 拼接自 set-cookie 数组', /Array\.isArray\(r\.setCookie\)/.test(cookieFn))
ok('B2 搜索端点 = x/web-interface/search/type + search_type=video',
  /x\/web-interface\/search\/type\?/.test(searchFn) && /search_type=video/.test(searchFn))
ok('B2b 带 page / page_size=20', /'&page='\s*\+\s*page\s*\+\s*'&page_size=20'/.test(searchFn) || /page_size=20/.test(searchFn))
ok('B3 view 端点拿 cid', /x\/web-interface\/view\?bvid=/.test(viewFn))
ok('B4 playurl 端点逐字（qn=16 / fnval=0 / platform=html5 / high_quality=0）',
  /x\/player\/playurl\?bvid=/.test(playFn) && /qn=16&fnval=0&platform=html5&high_quality=0/.test(playFn))
ok('B4b 取 durl[0].url 与 .size', /durl\s*&&\s*j\.data\.durl\[0\]/.test(playFn) && /size:\s*Number\(d\.size\)/.test(playFn))
ok('B5 cookie 缓存 5 分钟（避免每次搜索多打首页）', /300000/.test(cookieFn) && /_biliCk\s*=\s*\{\s*cookie:/.test(cookieFn))
ok('B6 风控失败 → 强制换 cookie 重试一次', /_biliCookie\(true\)/.test(searchFn))
ok('B7 Referer/UA 显式声明（B 站接口要 Referer）', /Referer:\s*BILI_REF/.test(reqFn) && /'User-Agent':\s*BILI_UA/.test(reqFn))
ok('B8 搜索标题剥掉 <em> 高亮标签', /replace\(\/<\[\^>\]\+>\/g,\s*''\)/.test(searchFn))
ok('B9 封面 // 前缀补 https:', /indexOf\('\/\/'\)\s*===\s*0\s*\?\s*'https:'\s*\+/.test(searchFn))

// ───────── C. 纯函数真跑 ─────────
console.log('── C. 纯函数真跑（bvid 提取 / 时长解析）')
try {
  const bvid = runFn(IDX, '_biliBvid', {})
  ok('C1a 纯 bvid', bvid('BV1qdcbzhEjV') === 'BV1qdcbzhEjV')
  ok('C1b 完整链接', bvid('https://www.bilibili.com/video/BV1qdcbzhEjV/?spm=x') === 'BV1qdcbzhEjV')
  ok('C1c 短链/分享文本', bvid('看这个 https://b23.tv/abc 里 BV1MRac6TE23 不错') === 'BV1MRac6TE23')
  ok('C1d 非 B 站 → 空串', bvid('https://www.douyin.com/video/7610621') === '')
  ok('C1e 空输入 → 空串', bvid('') === '' && bvid(null) === '')
} catch (e) { ok('C1 真跑异常：' + e.message, false) }

try {
  const dur = runFn(IDX, '_biliDurSec', {})
  ok('C2a "2:51" → 171', dur('2:51') === 171)
  ok('C2b "28:24" → 1704', dur('28:24') === 1704)
  ok('C2c "1704:3"（秒:毫秒 形态）→ 1704 而非 28 小时', dur('1704:3') === 1704)
  ok('C2d "1:02:03" → 3723', dur('1:02:03') === 3723)
  ok('C2e 空/非法 → 0', dur('') === 0 && dur(null) === 0)
} catch (e) { ok('C2 真跑异常：' + e.message, false) }

try {
  const dt = runFn(IDX, '_biliDurText', {})
  ok('C3a 171 → "2:51"', dt(171) === '2:51')
  ok('C3b 1704 → "28:24"', dt(1704) === '28:24')
  ok('C3c 86485 → "24:01:25"（跨小时）', dt(86485) === '24:01:25')
  ok('C3d 0 → ""', dt(0) === '')
} catch (e) { ok('C3 真跑异常：' + e.message, false) }

// 体积 → effect 判定（与源码同式真跑）
try {
  const soft = 30 * 1024 * 1024
  const eff = s => (s > soft ? 'file-card' : 'inline')
  ok('C4a 10MB → inline（3 分钟短片的实测体积）', eff(10407026) === 'inline')
  ok('C4b 31MB → file-card（官方静默降级）', eff(31 * 1048576) === 'file-card')
  ok('C4c 恰好 30MB → inline（边界取「不大于」）', eff(30 * 1048576) === 'inline')
} catch (e) { ok('C4 真跑异常：' + e.message, false) }

// ───────── D. 搜索编排 ─────────
console.log('── D. 搜索编排（B 站主源 + Bing 兜底）')
const sVideo = extractFn(IDX, '_searchVideoMedia')
ok('D1 B 站在前、Bing 在后', sVideo.indexOf('_biliSearch') > 0 && sVideo.indexOf('_biliSearch') < sVideo.indexOf('cn.bing.com/videos/search'))
ok('D2 B 站失败被 catch 降级（不抛出、不阻塞）', /catch\s*\(e\)[\s\S]{0,200}MEDIA-VIDEO[\s\S]{0,80}B站源失败/.test(sVideo))
ok('D3 Bing 兜底项标记 sendable:false', /source:\s*'bing',\s*sendable:\s*false/.test(sVideo))
ok('D4 B 站项 sendable:true', /sendable:\s*true/.test(searchFn))
ok('D5 去重按 bvid', /used\.has\(it\.bvid\)/.test(sVideo))
ok('D6 sources 声明含 bilibili', /sources\s*=\s*\['bilibili',\s*'bing'\]/.test(IDX))
ok('D7 顶层 canDirectSend 不再按类型一刀切（视频也可直发）', /canDirectSend:\s*true/.test(IDX))
ok('D7b 旧文案「无法在 QQ 内嵌播放」已消失', !/无法在 QQ 内嵌播放/.test(IDX))
ok('D8 note 说明 B 站可内嵌 / Bing 只能复制', /B站结果可「▶ 内嵌播放」直发/.test(IDX) && /Bing 结果只有观看页链接/.test(IDX))

// ───────── E. 路由 / 命令 / 分流 ─────────
console.log('── E. 路由注册与链接分流')
ok('E1 dispatch 有 media/send_bili_video', /case 'media\/send_bili_video':\s*return await handleMediaSendBiliVideo\(event\)/.test(IDX))
ok('E2 命令列表有 media/send_bili_video', /\{\s*name:\s*'media\/send_bili_video'/.test(IDX))
ok('E3 media/search 描述已更新（B站内嵌+Bing兜底）', /视频B站内嵌\+Bing兜底/.test(IDX))
const suFn = extractFn(IDX, 'handleMediaSendUrl')
ok('E4 handleMediaSendUrl 对 B 站链接分流',
  suFn.indexOf('bilibili') > 0 && suFn.indexOf('b23') > 0 && suFn.indexOf('handleMediaSendBiliVideo') > 0)
ok('E4b 分流只在视频类型下生效', suFn.indexOf('fileType === 2 &&') > 0)

// ───────── F. 前端 ─────────
console.log('── F. 小程序前端')
ok('F1 canInline = video 且有 bvid', /const canInline = !!\(type === 'video' && it\.bvid\)/.test(MEDIA_JS))
ok('F2 canInline 时动作文案为「▶ 内嵌」', /\(canInline \? '▶ 内嵌' : '发链接'\)/.test(MEDIA_JS))
ok('F3 保留 bvid 字段供发送', /bvid:\s*it\.bvid \|\| ''/.test(MEDIA_JS))
ok('F4 时长优先用云端 durationText（B 站含小时）', /durationText:\s*it\.durationText \|\| _durText\(it\.duration\)/.test(MEDIA_JS))
ok('F5 onSendResult：video + bvid → _sendBiliVideoResult', /if \(it\.bvid\) return this\._sendBiliVideoResult\(it, scene, target\)/.test(MEDIA_JS))
ok('F6 video 无 bvid 才退回发链接', /it\.kind === 'video'\)\s*\{[\s\S]{0,140}return this\._sendLinkResult\(it, scene, target\)/.test(MEDIA_JS))
ok('F7 _sendBiliVideoResult 调 media/send_bili_video', /api\.call\('media\/send_bili_video'/.test(MEDIA_JS))
ok('F7b 传 bvid + pageUrl + 目标', /bvid:\s*it\.bvid,\s*url:\s*it\.pageUrl,\s*targetOpenid:\s*target/.test(MEDIA_JS))
ok('F8 结果面板区分 inline / file-card', /d\.effect === 'inline'/.test(MEDIA_JS) && /视频已内嵌播放/.test(MEDIA_JS))
ok('F9 结果面板披露清晰的发送后表现', /发送后表现:/.test(MEDIA_JS))
ok('F10 UP 主字段透传到渲染行', /author:\s*it\.author \|\| ''/.test(MEDIA_JS))
ok('F11 wxml 有「▶ 可内嵌」徽标绑定', /sr-inline[^>]*>▶ 可内嵌</.test(WXML) && /wx:if="\{\{item\.canInline\}\}"/.test(WXML))
ok('F12 wxml 显示 UP 主', /wx:elif="\{\{item\.author\}\}"/.test(WXML))
ok('F13 wxss 定义了 .sr-inline', /^\.sr-inline\s*\{/m.test(WXSS))
ok('F14 底部提示说明内嵌播放与体积上限', /B站 360P，≤30MB 群里点开即播/.test(WXML))
ok('F15 wxml 引用的类都在 wxss 定义过（新增项）',
  ['sr-inline'].every(c => new RegExp('^\\.' + c + '\\s*\\{', 'm').test(WXSS)))

// ───────── G. 反例守卫 ─────────
console.log('── G. 反例守卫（防止退回「视频只能发链接」的旧行为）')
ok('G1 不再存在「视频只有观看页链接」的能力声明', !/视频只有观看页链接，不能直发/.test(IDX))
ok('G2 视频分支不再无条件走发链接', !/it\.kind === 'video' \|\| !it\.sendable\) return this\._sendLinkResult/.test(MEDIA_JS))
ok('G3 Bing 结果仍不可伪装成可直发', /sendable:\s*false/.test(sVideo))
ok('G4 未引入对抖音/快手等无直链源的硬塞（不出现 douyin 直发）', !/send_douyin|douyin.*fileType:\s*2/i.test(IDX))
// 🚨 实测事故：本轮首版把 webhook 专有的 `_log()` 抄进 api 侧 → ReferenceError: _log is not defined
//    整条发送链路被兜底成「内部错误」。api 侧的日志惯例是 console.*（CLS 只收 console.*）。
ok('G5 api 侧不得调用 webhook 专有的 _log()', !/\b_log\(/.test(biliFn) && !/\b_log\(/.test(sVideo))
ok('G5b 改用 console.*（与 api 侧既有惯例一致）',
  /console\.log\('\[MEDIA-BILI\]/.test(biliFn) && /console\.error\('\[MEDIA-BILI-FAIL\]/.test(biliFn) && /console\.warn\('\[MEDIA-VIDEO\]/.test(sVideo))

// ───────── H. 频道 B站链接移动端兼容改写 ─────────
// 背景（2026-10-06 / 10-08 用户截图两轮实测）：频道**论坛帖**里的 B站链接在手机 QQ 内置浏览器被拒载
//   （「如需浏览，请使用浏览器访问」），PC 端正常。论坛帖**没有内联键盘** ⇒ 只能靠 markdown 行内链接。
//   第一版改写到 CloudBase 静态托管**默认域名**（*.tcloudbaseapp.com）—— 该域名同为未备案共享域名，
//   同样命中腾讯「默认域名提醒 / 拦截」⇒ 落地页在手机端根本加载不到，白改。
//   第二版：改写到腾讯安全域的 middle.html 中间页 —— ❌ 2026-10-08 当场证伪（用户截图 + 服务端实测）：
//     实测该 URL 返回 <title>提示</title> + tencentsecsdk（腾讯安全 SDK），它**本身就是拦截提示页** ⇒
//     把用户直接送进「如需浏览，请使用浏览器访问」，比不改写还差。
//   第三版（本守卫锁定）：**彻底废弃中间页**。
//     ① 主推 `bilibili://video/BV…` 原生 scheme（装了 App 一步直达，不经内置浏览器、不受域名拦截）；
//     ② 未配 BILI_LANDING ⇒ 如实回落**规范化原始观看页链接**（可长按复制到浏览器）；
//     ③ 配了 BILI_LANDING ⇒ 走已备案**自建落地页** <域名>/bili.html?bvid=（唤起 App / 引导浏览器）。
console.log('── H. 频道 B站链接改写（App scheme 优先 / 可选自建落地页 / 🚫 无中间页）')
try {
  // 默认分支：未配 BILI_LANDING ⇒ BILI_HOST='' ⇒ 回落规范化原始观看页（**不是**任何中间页）
  const webOf = function (bv) { return 'https://www.bilibili.com/video/' + bv }
  const f = runFn(IDX, '_chanBiliSafeUrl', { BILI_HOST: '' })
  ok('H1 未配落地页时回落规范化的原始观看页（www.bilibili.com/video/BV…）', f('https://www.bilibili.com/video/BV1qdcbzhEjV') === webOf('BV1qdcbzhEjV'))
  ok('H2 同上（m.bilibili.com 主页形态）', f('https://m.bilibili.com/video/BV1MRac6TE23') === webOf('BV1MRac6TE23'))
  ok('H3 同上（b23.tv 短链）', f('https://b23.tv/BV1qdcbzhEjV') === webOf('BV1qdcbzhEjV'))
  ok('H4 非 B站链接原样返回（微博）', f('https://weibo.com/123') === 'https://weibo.com/123')
  ok('H5 公众号链接原样返回', f('https://mp.weixin.qq.com/s/abc') === 'https://mp.weixin.qq.com/s/abc')
  ok('H6 空输入原样返回', f('') === '')
  // 自建落地页分支：配了 BILI_HOST ⇒ 走 <域名>/bili.html?bvid=
  const f2 = runFn(IDX, '_chanBiliSafeUrl', { BILI_HOST: 'https://example.com/bili.html' })
  ok('H6b 配 BILI_LANDING 时走自建落地页 <域名>/bili.html?bvid=',
    f2('https://www.bilibili.com/video/BV1qdcbzhEjV') === 'https://example.com/bili.html?bvid=BV1qdcbzhEjV')
  // 原生 scheme 链接（非 B站 ⇒ 空串）
  const g = runFn(IDX, '_chanBiliAppUrl', {})
  ok('H6c _chanBiliAppUrl 产出 bilibili://video/BV…', g('https://www.bilibili.com/video/BV1qdcbzhEjV') === 'bilibili://video/BV1qdcbzhEjV')
  ok('H6d _chanBiliAppUrl 对非 B站链接返回空串', g('https://weibo.com/123') === '')
} catch (e) { ok('H 真跑异常：' + e.message, false) }
// 集成点：_chanForm 论坛分支必须把改写真正接进去，否则改写函数写了也没用
ok('H7 _chanForm 论坛 md 循环对链接套用 _chanBiliSafeUrl',
  /for \(const l of links\)[\s\S]{0,240}_chanBiliSafeUrl\(l\.url\)/.test(IDX))
ok('H8 _chanForm 论坛 plain 兜底循环对链接套用 _chanBiliSafeUrl',
  /const su = _chanBiliSafeUrl\(l\.url\)/.test(IDX))
// 🚨 反例守卫（2026-10-08 三次修复）：中间页域名 / 专有参数名不得再出现在实现或注释里
//    —— 那是拦截页，不是跳转页。（注释也不留字面，免得后人照抄；历史原因见本段上方说明。）
ok('H9 🚫 源码不得再出现中间页域名 c.pc.qq.com（实测为腾讯安全拦截页）',
  !/c\.pc\.qq\.com/.test(IDX))
ok('H9b 🚫 源码不得再出现中间页专有参数名 pfurl（防换个域名抄回来）',
  !/pfurl/.test(IDX))
ok('H10 BILI_LANDING 环境变量可切到自建落地页',
  /process\.env\.BILI_LANDING/.test(IDX) && /const BILI_HOST = BILI_LANDING \? BILI_LANDING \+ '\/bili\.html' : ''/.test(IDX))
ok('H11 论坛 md 并列给出 bilibili:// 原生链接',
  /_chanMdLink\(md, _chanBiliAppUrl\(l\.url\), '📺 用B站App打开'\)/.test(IDX))
ok('H12 🚨 App scheme 链接排在网页链接**之前**（顺序即优先级：装了 App 一步直达）',
  /if \(mediaUrl\) \{\s*\n\s*md = _chanMdLink\(md, _chanBiliAppUrl\(mediaUrl\),[\s\S]{0,220}md = _chanMdLink\(md, _chanBiliSafeUrl\(mediaUrl\)/.test(IDX))
ok('H13 未配落地页且确有 B站链接时，如实给出「怎么打开」的提示',
  /!BILI_HOST && hasBili/.test(IDX) && /手机 QQ 内请点「📺 用B站App打开」/.test(IDX))

// ───────── I. 视频「链接卡 → 内嵌」兜底（2026-10-09 新增）─────────
// 背景：用户反馈「视频推送时只显示链接网址、没有内嵌视频卡片」。根因：候选/搜索里某些条目只带了
//   B站观看页链接（pageUrl = bilibili.com/video/BVxxx）却没带 bvid 字段（典型：Bing 兜底源回的 B站页、
//   或用户手动贴的链接）→ 原本漏判成「无 bvid」直接走 _webVideoLinkCard（群里只剩一条跳转按钮）。
//   修法：在 _taskBuildWebVideo 里从 pageUrl 反解 bvid 补上，争取走内嵌视频（file_type=2，QQ 里点了页内播放）；
//   并对 B站 resolve/playurl 失败做一次性重试，避免偶发抖动就降级成链接卡。
console.log('── I. 视频链接卡 → 内嵌兜底（_taskBuildWebVideo 反解 bvid + 重试）')
const twv = extractFn(IDX, '_taskBuildWebVideo')
ok('I1 _taskBuildWebVideo 存在', !!twv)
ok('I1b 从 pageUrl 反解 bvid 补到条目上（修复「只显示链接网址」）',
  /list\.forEach\(function \(it\)\s*\{[\s\S]{0,260}_biliBvid\(it\.pageUrl\)/.test(twv))
ok('I1c 反解后写入 it.bvid（无 bvid 的才动，已有 bvid 不覆盖）',
  /if \(it && !it\.bvid\)\s*\{[\s\S]{0,160}it\.bvid = b/.test(twv))
ok('I2 plain 只收「无 bvid 的观看页」（B站链接已被反解成 hit → 走内嵌，不再进链接卡）',
  /const plain = list\.filter\(x => x && x\.pageUrl && !x\.bvid\)\[0\]/.test(twv))
ok('I3 B站 resolve/playurl 失败重试一次（而非一次失败就降级链接卡）',
  /for \(let _bi = 0; _bi < 2 && !\(play && play\.url\); _bi\+\+\)/.test(twv))
ok('I3b 重试预算对半切分、不顶穿云函数超时',
  /Math\.floor\(TASK_WEB_VIDEO_BUDGET \/ 2\)/.test(twv))
ok('I4 内嵌成功仍走 file_type: 2（QQ 内页内播放，不跳外链）',
  /media:\s*\{\s*url:\s*play\.url,\s*fileType:\s*2,\s*caption:/.test(twv))

console.log('\n===============================================')
console.log(fail === 0
  ? '✅ 全部通过：' + pass + ' 条断言'
  : '❌ 失败 ' + fail + ' 条 / 通过 ' + pass + ' 条\n   ' + failures.join('\n   '))
console.log('===============================================\n')
process.exit(fail === 0 ? 0 : 1)
