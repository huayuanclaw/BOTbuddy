/**
 * 守卫：富媒体是否真的「融入会话」，以及独立页面下线后有没有把功能一起带走
 * ------------------------------------------------------------------
 * 用户要求：检测富媒体是否已融入单聊 / 群聊 / 频道，融入就把「富媒体」页隐藏掉。
 *
 * 检测结论（本守卫锁死的就是这个结论）：
 *   · 单聊：输入条本地文件直传（c2c/send msgType=media）+ 网络素材面板（直链/搜索）
 *   · 群聊：输入条本地文件直传（media/send_url fileData）+ 网络素材面板
 *   · 子频道：官方消息体只有 image 字段 ⇒ 图片 URL + 网络找图（回填后走统一发送链路）
 *   · 频道私信：官方无附件通道 ⇒ 面板明确阻断，绝不假装能发
 *
 * 因此「隐藏页面」不等于「砍功能」：原页面的网上搜索 / 直链必须能在会话里用。
 * 本守卫就是防这件事被后来的改动悄悄破坏：
 *   ① 纯函数判据（直链视频识别 / 文件名）vm 真跑；
 *   ② 三个场景的接线逐条静态断言（含 dm 的「如实拒绝」）；
 *   ③ 导航下线口径（NAV_META.hidden + 过滤函数 vm 真跑 + 路由保留）；
 *   ④ 6 处变异翻红 —— 判据改坏必须红，否则守卫本身是假绿。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
let ts = null
try { ts = require('typescript') } catch (e) {
  try { ts = require(path.join(__dirname, '..', 'desktop', 'node_modules', 'typescript')) } catch (e2) { ts = null }
}

const ROOT = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? '\n       ↳ ' + detail : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function read(p) { return fs.readFileSync(path.join(ROOT, p), 'utf8') }

function transpile(code) {
  return ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 }
  }).outputText
}
function loadTs(code) {
  const sandbox = {
    module: { exports: {} }, exports: {}, console, Date, Math, JSON, Number, String, Array, Object, Map, Set, RegExp, Error
  }
  sandbox.exports = sandbox.module.exports
  vm.runInNewContext(transpile(code), sandbox, { timeout: 5000 })
  return sandbox.module.exports
}

const LIB_PATH = 'desktop/src/lib/mediaPicker.ts'
const SLICES_PATH = 'desktop/src/lib/slices.ts'
const CHAT_PATH = 'desktop/src/pages/c2c/Chat.page.tsx'
const CHANNEL_PATH = 'desktop/src/pages/channel/Channel.page.tsx'
const PICKER_PATH = 'desktop/src/components/MediaPicker.tsx'
const RAIL_PATH = 'desktop/src/layout/AppRail.tsx'
const MAIN_PATH = 'desktop/src/main.tsx'

const libSrc = read(LIB_PATH)
const slicesSrc = read(SLICES_PATH)
const chatSrc = read(CHAT_PATH)
const channelSrc = read(CHANNEL_PATH)
const pickerSrc = read(PICKER_PATH)
const railSrc = read(RAIL_PATH)
const mainSrc = read(MAIN_PATH)

/* ══════════════════════════════════════════════════════════
   A. 纯函数判据（vm 真跑）
   ══════════════════════════════════════════════════════════ */
section('A. 直链判据（vm 真跑 lib/mediaPicker.ts）')
const lib = loadTs(libSrc)
ok('A0 模块导出 isDirectVideo / fileNameOf', typeof lib.isDirectVideo === 'function' && typeof lib.fileNameOf === 'function',
  '导出：' + Object.keys(lib).join(','))
ok('A1 mp4 直链判定为可发', lib.isDirectVideo('https://a.com/v/a.mp4') === true)
ok('A2 B 站观看页判定为不可发（这是最容易骗过用户的一条）',
  lib.isDirectVideo('https://www.bilibili.com/video/BV1xx411c7mD') === false)
ok('A3 带 query 的 mp4 仍可发', lib.isDirectVideo('https://a.com/a.mp4?sign=1') === true)
ok('A4 大写扩展名 / mov 可发', lib.isDirectVideo('HTTP://A.COM/A.MP4') === true && lib.isDirectVideo('https://a.com/a.mov') === true)
ok('A5 非 http(s) 一律不可发', lib.isDirectVideo('ftp://a.com/a.mp4') === false && lib.isDirectVideo('') === false)
ok('A6 文件名去掉 query / hash 且截断', lib.fileNameOf('https://a.com/p/图.png?x=1#y') === '图.png',
  '实际：' + lib.fileNameOf('https://a.com/p/图.png?x=1#y'))
ok('A7 无文件名时给兜底名', lib.fileNameOf('https://a.com/') === '网络素材', '实际：' + lib.fileNameOf('https://a.com/'))
ok('A8 结果行动作：真直链视频=发送、观看页=发卡片（绝不假装是「发送」富媒体）',
  lib.itemActionOf({ url: 'https://a.com/a.mp4' }, 'video').act === 'send' &&
  lib.itemActionOf({ url: 'https://www.bilibili.com/video/BV1xx411c7mD' }, 'video').act === 'card' &&
  lib.itemActionOf({}, 'video').act === 'open',
  JSON.stringify([lib.itemActionOf({ url: 'https://a.com/a.mp4' }, 'video'), lib.itemActionOf({ url: 'https://www.bilibili.com/video/BV1xx411c7mD' }, 'video')]))
ok('A9 音频结果一律点歌（不走直链/打开）',
  lib.itemActionOf({ url: 'https://music.163.com/song/1' }, 'audio').act === 'song')
ok('A10 跳转地址优先观看页 pageUrl，缺失才用 url',
  lib.pageLinkOf({ pageUrl: 'https://www.bilibili.com/video/BV1xx411c7mD', url: 'https://i0.hdslb.com/x.jpg' }) === 'https://www.bilibili.com/video/BV1xx411c7mD' &&
  lib.pageLinkOf({ url: 'https://a.com/p' }) === 'https://a.com/p')
ok('A11 非 http(s) 的地址给空串（不打开空白页）',
  lib.pageLinkOf({ url: 'javascript:alert(1)' }) === '' && lib.pageLinkOf(null) === '')
ok('A12 发送闸：观看页当视频发不出去、mp4 可以、当文件发不受此限',
  lib.urlSendable('https://www.bilibili.com/video/BV1xx411c7mD', 2) === false &&
  lib.urlSendable('https://a.com/a.mp4', 2) === true &&
  lib.urlSendable('https://www.bilibili.com/video/BV1xx411c7mD', 4) === true &&
  lib.urlSendable('', 1) === false)

/* ══════════════════════════════════════════════════════════
   B. 三个场景的接线
   ══════════════════════════════════════════════════════════ */
section('B. 会话内接线（单聊 / 群聊 / 子频道 / 频道私信）')
ok('B1 消息页引入并渲染网络素材面板',
  /import MediaPicker from '@\/components\/MediaPicker'/.test(chatSrc) && /<MediaPicker kind=\{d\.activeKind\}/.test(chatSrc))
ok('B2 单聊富媒体走 c2c/send 的 msg_type=7（mediaUrl / fileData）',
  /callAuto\('c2c\/send'/.test(chatSrc) && /msgType: 'media', replyToMsgId: passiveId/.test(chatSrc) && /mediaUrl: String\(m\.url \|\| ''\)/.test(chatSrc))
ok('B3 群聊富媒体走 media/send_url 且 targetType=group',
  /callAuto\('media\/send_url'/.test(chatSrc) && /targetType: 'group', targetId: id/.test(chatSrc))
ok('B4 频道私信如实拒绝附件（不假装能发）',
  /activeKind === 'dm'[\s\S]{0,160}没有附件通道/.test(chatSrc))
ok('B5 输入条上有素材入口且私信禁用',
  /onClick=\{ctx\.toggleMedia\}/.test(chatSrc) && /disabled=\{d\.activeKind === 'dm'\} onClick=\{ctx\.toggleMedia\}/.test(chatSrc))
ok('B6 频道页引入面板，且只回填图片 URL（不另开发送链路）',
  /import MediaPicker from '@\/components\/MediaPicker'/.test(channelSrc) &&
  /<MediaPicker kind="channel" inline/.test(channelSrc) &&
  /msgImage: String\(\(m && m\.url\) \|\| ''\)/.test(channelSrc) &&
  !/media\/send_url/.test(channelSrc))
ok('B7 面板覆盖三种场景 + 私信阻断文案',
  /'friend' \| 'group' \| 'dm' \| 'channel'/.test(pickerSrc) &&
  /blocked/.test(pickerSrc) && /没有附件通道/.test(pickerSrc))
ok('B8 面板不做「假发送」：只回传 onPick，不自己调发送 action',
  !/callAuto\(/.test(pickerSrc) && /onPick\(\{ url/.test(pickerSrc))

/* ══════════════════════════════════════════════════════════
   F. 点结果 → 打开网页 + 网址带进直链框（2026-12-09 需求）
   ══════════════════════════════════════════════════════════ */
section('F. 结果点击跳转 / 回填直链（不做「假解析」）')
ok('F1 点条目标题会打开原网页', /function openItem\(it: any\)/.test(pickerSrc) && /window\.open\(page, '_blank'/.test(pickerSrc))
ok('F2 打开后把网址自动填进直链框，并切到「直链」页',
  /setUrl\(page\)/.test(pickerSrc) && /setTab\('url'\)/.test(pickerSrc) && /setUrlNote\(/.test(pickerSrc))
ok('F3 条目标题是按钮且点了就走 openItem（不是死文字）',
  /className="qq-mpop-item-t"[\s\S]{0,120}onClick=\{\(\) => openItem\(it\)\}/.test(pickerSrc))
ok('F4 按钮文案/动作由 itemActionOf 决定（观看页不会再显示成「发送」）',
  /const act = itemActionOf\(it, t\)/.test(pickerSrc) && /act\.label/.test(pickerSrc) && /act\.act === 'open'/.test(pickerSrc))
ok('F5 直链页对「视频类型 + 非 mp4/mov」当场拦下（回填的观看页不会发出去才报错）',
  /urlSendable\(u, t\.ft\)/.test(pickerSrc) &&
  lib.urlSendable('https://www.bilibili.com/video/BV1xx411c7mD', 2) === false &&
  lib.urlSendable('https://a.com/a.mp4', 2) === true)
ok('F6 直链页有回填提示位（用户知道链接是从结果带过来的）',
  /qq-mpop-note">\{urlNote\}/.test(pickerSrc))
const mediaSrv = read('server/src/actions/media.js')
ok('F7 后端不再承诺「B站结果可内嵌播放」（实测：无 Referer 一律 403）',
  !/可内嵌播放/.test(mediaSrv) && /Referer/.test(mediaSrv) && /403/.test(mediaSrv))

/* ══════════════════════════════════════════════════════════
   G. 网上搜索图片「发送失败」的修复（40093007）
   --------------------------------------------------------
   现象：点搜索结果里的图 → QQ 回 `40093007 富媒体文件下载失败`。
   根因：官方是「按 URL 现取现发」，而 360 结果里大量图源已失效
        （实测前 24 条有 16 条 404 / Content-Type 是 octet-stream）。
   修法：① 搜索时预筛（Bing 优先 + 并发探测，剔除取不到的）；
        ② 点发送前本地再探一次（media/check_url），失败就标记失效并提示换一张；
        ③ http 优先升 https；④ 错误码补人话。
   ══════════════════════════════════════════════════════════ */
section('G. 图片发送失败（40093007）修复')
const magic = (() => {
  try { return require(path.join(ROOT, 'server', 'src', 'actions', 'media.js'))._magicOf } catch (e) { return null }
})()
ok('G0 图片魔数判据可用（导出给守卫真跑）', typeof magic === 'function')
if (typeof magic === 'function') {
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  const gif = Buffer.from('GIF89a______', 'ascii')
  const webp = Buffer.from('RIFF____WEBP', 'ascii')
  const html = Buffer.from('<!DOCTYPE html>', 'ascii')
  ok('G1 认得出 JPEG / PNG / GIF / WEBP', magic(jpg) === 'jpeg' && magic(png) === 'png' && magic(gif) === 'gif' && magic(webp) === 'webp',
    [magic(jpg), magic(png), magic(gif), magic(webp)].join(','))
  ok('G2 HTML 错误页不被当成图片（图源 404 常回 html）', magic(html) === '' && magic(Buffer.alloc(0)) === '')
}
ok('G3 搜索图片时先探测再返回（前 48 条 / 并发 10）',
  /_probeImages\(list, 48, 10, 6000\)/.test(mediaSrv) && /async function _probeImages/.test(mediaSrv))
ok('G4 Content-Type 不是 image 一律判不可发（octet-stream 是 40093007 高发区）',
  /ct\.indexOf\('image\/'\) !== 0\)[\s\S]{0,400}?ok: false/.test(mediaSrv))
ok('G5 http 明文优先升 https 再探（QQ 侧下载对协议更保守）',
  /_probeOnce\(up, timeoutMs\)[\s\S]{0,160}?upgraded: true/.test(mediaSrv))
ok('G6 搜索结果的顺序改成 Bing 优先（360 老图失效率高）',
  /connected\.push\('bing'\)[\s\S]{0,120}?connected\.push\('360'\)/.test(mediaSrv))
ok('G7 注册了 media/check_url（点发送前最后一道闸）',
  /reg\('media\/check_url'/.test(mediaSrv) && /data: \{ url: r\.url \|\| u/.test(mediaSrv))
ok('G8 单聊/群聊点图先把图取回本地（media/fetch_image），不再把 URL 丢给 QQ 下载',
  /await call\('media\/fetch_image', \{ url: u \}\)/.test(pickerSrc))
ok('G8b 子频道没有 file_data 通道 ⇒ 只做可用性校验（media/check_url）',
  /if \(imageOnly\) \{[\s\S]{0,400}?media\/check_url/.test(pickerSrc))
ok('G9 失效图在界面上禁用并显示「失效」（不让用户反复踩）',
  /disabled=\{isDead \|\| !!checking\}/.test(pickerSrc) && /'失效'/.test(pickerSrc))
ok('G10 单聊/群聊发出去的是 fileData（url 置空）——彻底绕开 QQ 侧下载',
  /onPick\(\{\s*fileData, url: ''/.test(pickerSrc))
ok('G12 后端 media/fetch_image 有 4MB 上限 + 魔数校验（取回的不是图片就拒）',
  /reg\('media\/fetch_image'/.test(mediaSrv) &&
  /GRAB_IMAGE_MAX = 4 \* 1024 \* 1024/.test(mediaSrv) &&
  /_magicOf\(buf\.slice\(0, 12\)\)/.test(mediaSrv))
const qqSrc = read('server/src/qqClient.js')
ok('G11 错误码 40093007 有人话解释（换一张 / 先下载再上传）',
  /40093007:/.test(qqSrc) && /换一张图/.test(qqSrc))

/* ══════════════════════════════════════════════════════════
   H. 会话内卡片发送（图片 / 视频 / 音频统一兜底）
   ══════════════════════════════════════════════════════════ */
section('H. 会话内「网络素材」卡片发送（与定时推送同一套构建器）')
ok('H1 服务端注册 media/send_card', /reg\('media\/send_card'/.test(mediaSrv))
ok('H2 卡片用 subCard.cardGeneric 构建（与定时推送同源，不另写一套排版）',
  /require\('\.\.\/subCard'\)/.test(mediaSrv) && /sub\.cardGeneric\(/.test(mediaSrv))
ok('H3 三级降级：带封面 → 去封面 → 纯文本（封面挂了不拖累整条消息）',
  /mode: 'card'/.test(mediaSrv) && /mode: 'no-cover'/.test(mediaSrv) && /mode: 'text'/.test(mediaSrv))
ok('H4 单聊用 c2cMarkdown + markdown 类型（单聊接口不认 keyboard，链接走超链接）',
  /card\.c2cMarkdown/.test(mediaSrv) && /'markdown', null, replyTo/.test(mediaSrv))
ok('H5 观看页 / 音源不可用给「发卡片」，不再只给「打开」',
  /act: 'card', label: '发卡片'/.test(libSrc) && /function pickAsCard/.test(pickerSrc))
ok('H6 音频取流失败静默降级卡片（外部音源挂了不该把用户卡在报错上）',
  /pickAsCard\(it, 'audio'\)/.test(pickerSrc) && !/点歌失败：/.test(pickerSrc))
ok('H7 富媒体被拒时自动改发卡片（只对有网页链接的结果降级）',
  /await this\.sendMediaCard\(m, kind, id/.test(chatSrc) && /已改发卡片/.test(chatSrc))
ok('H8 面板不再用「B 站直链必须带 Referer」把人挡回去（改成能发卡片）',
  !/B 站直链必须带 Referer/.test(pickerSrc))
ok('H9 卡片发送前必须有 http(s) 链接（不造空链接 / 不造假链接）',
  /const link = \/\^https\?:\\\/\\\/\/i\.test\(page\) \? page : ''/.test(mediaSrv) && /if \(!link\) return/.test(mediaSrv))

/* ══════════════════════════════════════════════════════════
   C. 页面下线口径
   ══════════════════════════════════════════════════════════ */
section('C. 富媒体页下线（导航隐藏 / 路由保留）')
const slices = loadTs(slicesSrc)
const meta = (slices.NAV_META || {}).media || {}
ok('C1 NAV_META.media 标了 hidden（强制关闭）', meta.hidden === true, JSON.stringify(meta))
const enabled = slices.resolveEnabled(slices.BASE_NAV_PAGES, {})
const keys = (enabled || []).map(p => p && p.key)
ok('C2 过滤后的导航里没有 media（vm 真跑 resolveEnabled）', keys.indexOf('media') < 0, '实际：' + keys.join(','))
ok('C3 其他主导航没被误伤（dashboard/c2c/channel 仍在）',
  keys.indexOf('dashboard') >= 0 && keys.indexOf('c2c') >= 0 && keys.indexOf('channel') >= 0)
ok('C4 图标栏 / 账户菜单不再有富媒体入口', !/nav\('\/media'\)/.test(railSrc))
ok('C5 路由仍注册（旧深链不 404，页面与 file_info 等高级能力保留）',
  /registerRoute\('\/media', MediaPage\)/.test(mainSrc))

/* ══════════════════════════════════════════════════════════
   D. 变异翻红
   ══════════════════════════════════════════════════════════ */
section('D. 变异翻红（14 处）')

// D1 直链判据改成「什么都放行」⇒ A2 必须红
{
  const mutated = libSrc.replace(/return \/\^https\?:\\\/\\\/\.\+\\\.\(mp4\|mov\)/, 'return /.*/; return /^https?:\\/\\/.+\\.(mp4|mov)')
  let red = false
  try { red = loadTs(mutated).isDirectVideo('https://www.bilibili.com/video/BV1xx411c7mD') === false } catch (e) { red = false }
  ok('D1 放宽直链正则 ⇒ 断言转红', red === false)
}

// D2 群聊 targetType 写错 ⇒ B3 必须红
{
  // 注意：文件里有两处 targetType:'group'（旧附件路径 + 新素材面板），必须全替换才咬得住
  const mutated = chatSrc.split("targetType: 'group'").join("targetType: 'c2c'")
  ok('D2 群聊 targetType 改成 c2c ⇒ 断言转红', /targetType: 'group', targetId: id/.test(mutated) === false)
}

// D3 单聊 msgType 写回 text ⇒ B2 必须红
{
  const mutated = chatSrc.replace(/msgType: 'media', replyToMsgId: passiveId/, "msgType: 'text', replyToMsgId: passiveId")
  ok('D3 单聊 msgType 退回 text ⇒ 断言转红', /msgType: 'media', replyToMsgId: passiveId/.test(mutated) === false)
}

// D4 频道页回填字段写错 ⇒ B6 必须红
{
  const mutated = channelSrc.replace(/msgImage: String\(\(m && m\.url\) \|\| ''\)/, "msgImage: ''")
  ok('D4 频道页不回填图片 URL ⇒ 断言转红', /msgImage: String\(\(m && m\.url\) \|\| ''\)/.test(mutated) === false)
}

// D5 私信不再拒绝 ⇒ B4 必须红
{
  const mutated = chatSrc.replace(/activeKind === 'dm'[\s\S]{0,160}没有附件通道/, "activeKind === 'none'")
  ok('D5 去掉私信拒绝分支 ⇒ 断言转红', /activeKind === 'dm'[\s\S]{0,160}没有附件通道/.test(mutated) === false)
}

// D6 hidden 改回 false ⇒ C1/C2 必须红
{
  const mutated = slicesSrc.replace(/hidden: true, nav: true, defaultOn: true \},\n  c2c:/, 'hidden: false, nav: true, defaultOn: true },\n  c2c:')
  const m2 = loadTs(mutated)
  const stillHidden = ((m2.NAV_META || {}).media || {}).hidden === true
  const stillGone = (m2.resolveEnabled(m2.BASE_NAV_PAGES, {}) || []).map(p => p && p.key).indexOf('media') < 0
  ok('D6 hidden 改回 false ⇒ 导航里重新出现 media', stillHidden === false && stillGone === false)
}

// D7 结果行动作退化成「永远发送」⇒ A8 必须红（观看页又变回可点的「发送」）
{
  const mutated = libSrc.replace(
    /if \(isDirectVideo\(String\(\(item && item\.url\) \|\| ''\)\)\) return \{ act: 'send', label: '发送' \}/,
    "return { act: 'send', label: '发送' }")
  let became = false
  try { became = loadTs(mutated).itemActionOf({ url: 'https://www.bilibili.com/video/BV1xx411c7mD' }, 'video').act === 'send' } catch (e) { became = false }
  ok('D7 结果行动作永远「发送」⇒ A8 断言转红', became === true)
}

// D8 去掉「打开后回填直链框」⇒ F2 必须红
{
  const mutated = pickerSrc.replace(/[ \t]*setUrl\(page\)\n/, '')
  ok('D8 不回填直链框 ⇒ F2 断言转红', /setUrl\(page\)/.test(mutated) === false)
}

// D9 发送闸对视频不再校验扩展名 ⇒ A12 / F5 必须红（观看页又变成「发出去才报错」）
{
  const mutated = libSrc.replace("  if (Number(fileType) === 2) return isDirectVideo(u)\n", '')
  let became = false
  try { became = loadTs(mutated).urlSendable('https://www.bilibili.com/video/BV1xx411c7mD', 2) === true } catch (e) { became = false }
  ok('D9 视频不再校验 mp4/mov ⇒ A12 断言转红', became === true)
}

// D10 探测不再校验 Content-Type ⇒ G4 必须红（octet-stream 又会被放行，回到 40093007）
{
  const mutated = mediaSrv.replace(/if \(ct\.indexOf\('image\/'\) !== 0\) \{/, 'if (false) {')
  ok('D10 不校验 Content-Type ⇒ G4 断言转红', /ct\.indexOf\('image\/'\) !== 0\)/.test(mutated) === false)
}

// D11 点图不再取回本地 ⇒ G8 必须红
{
  const mutated = pickerSrc.replace(/await call\('media\/fetch_image', \{ url: u \}\)/, 'await Promise.resolve({ ok: true, data: {} })')
  ok('D11 点图不取回本地 ⇒ G8 断言转红', /call\('media\/fetch_image'/.test(mutated) === false)
}

// D12 观看页又退回「只能打开」⇒ H5 必须红（这正是「搜到内容发不出去」的老毛病）
{
  const mutated = libSrc.replace("  if (pageLinkOf(item)) return { act: 'card', label: '发卡片' }\n", '')
  ok('D12 观看页退回只能「打开」⇒ H5 断言转红', /act: 'card', label: '发卡片'/.test(mutated) === false)
}

// D13 音频取流失败又变成红色报错 ⇒ H6 必须红
{
  const mutated = pickerSrc.replace(
    "        // 音源不可用是外部依赖问题，不是用户操作错 —— 静默降级成卡片，别让用户卡在这里。\n        pickAsCard(it, 'audio')\n        return",
    "        setErr('点歌失败：' + String((g && g.message) || '未解析到音频数据'))\n        return")
  ok('D13 音频失败退回报错 ⇒ H6 断言转红', /pickAsCard\(it, 'audio'\)/.test(mutated) === false || /点歌失败：/.test(mutated) === true)
}

// D14 富媒体被拒不降级卡片 ⇒ H7 必须红
{
  const mutated = chatSrc.split("await this.sendMediaCard(m, kind, id").join("await Promise.resolve(null)")
  ok('D14 富媒体失败不降级卡片 ⇒ H7 断言转红', /await this\.sendMediaCard\(m, kind, id/.test(mutated) === false)
}

/* ══════════════════════════════════════════════════════════
   E. 真渲染（react-dom/server）：三种场景各渲染一次
   ══════════════════════════════════════════════════════════ */
section('E. 面板真渲染（react-dom/server）')
try {
  const DROOT = path.join(ROOT, 'desktop')
  const React = require(path.join(DROOT, 'node_modules', 'react'))
  const { renderToStaticMarkup } = require(path.join(DROOT, 'node_modules', 'react-dom', 'server'))
  const loadJsx = (file, deps) => {
    const code = fs.readFileSync(file, 'utf8')
    const js = ts.transpileModule(code, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019,
        jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true
      }
    }).outputText
    const sb = {
      module: { exports: {} }, exports: {}, console, Date, Math, JSON, Number, String, Array, Object, Map, Set, RegExp, Error,
      require: (n) => {
        if (n === 'react') return React
        if (n === 'react/jsx-runtime') return require(path.join(DROOT, 'node_modules', 'react', 'jsx-runtime'))
        if (deps && deps[n]) return deps[n]
        throw new Error('unexpected require ' + n)
      }
    }
    sb.exports = sb.module.exports
    vm.runInNewContext(js, sb, { timeout: 5000 })
    return sb.module.exports
  }
  const libMod = loadJsx(path.join(DROOT, 'src', 'lib', 'mediaPicker.ts'))
  const comp = loadJsx(path.join(DROOT, 'src', 'components', 'MediaPicker.tsx'), {
'@/components/Icon': { Icon: (p) => React.createElement('i', { 'data-icon': p && p.name }) },
    '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
    '@/lib/api': { call: async () => ({ ok: false }) },
    '@/lib/mediaPicker': libMod
  })
  const C = comp.default || comp
  const html = (props) => renderToStaticMarkup(React.createElement(C, props))
  const hFriend = html({ kind: 'friend', onPick: () => {}, onClose: () => {} })
  const hDm = html({ kind: 'dm', onPick: () => {}, onClose: () => {} })
  const hChan = html({ kind: 'channel', inline: true, onPick: () => {}, onClose: () => {} })
  ok('E1 单聊面板渲染出「网上搜索 / 直链 / 类型选择」',
    /网上搜索/.test(hFriend) && /直链/.test(hFriend) && /qq-mpop-chips/.test(hFriend))
  ok('E2 私信面板只给阻断说明，没有任何输入框（不假装能发）',
    /没有附件通道/.test(hDm) && !/<input/.test(hDm))
  ok('E3 子频道面板只留图片口径（无类型选择），且走文档流布局',
    /子频道只支持图片/.test(hChan) && /qq-mpop-inline/.test(hChan) && !/qq-mpop-chips/.test(hChan))
  ok('E4 三份输出都不含 <script（不引入 HTML 注入面）',
    !/<script/i.test(hFriend + hDm + hChan))
} catch (e) {
  ok('E 真渲染环境可用（缺 react/react-dom 视为环境问题，不计入功能失败）', false, String((e && e.message) || e))
}

console.log('\n──────────────────────────────')
console.log('通过 ' + pass + ' / 失败 ' + fail)
if (fail > 0) process.exitCode = 1
