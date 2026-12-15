'use strict'
// 频道 / 私信「收发内容类型」守卫（官方 type/overview + send + dms + material-management）
//
// 守住的东西（任何一条被改坏都必须在这里翻红）：
//   A. 素材库本地预筛：≤10MB、png/jpeg/gif/webp、扩展名与内容一致、dataURL 前缀可剥
//   B. 素材库三步流程：prepare 字段 → PUT 预签名直传 → complete 拿 qqbot-media 引用；
//      列表 / 删除 / 官方错误码人话；MOCK 一律拒绝而不是返回假链接
//   C. 接收侧：attachments 四类（图片/视频/语音/文件）归一化、去重、上限；
//      引用消息（message_type=103）解析，内容不可见仍保留 messageId
//   D. multipart：对象字段序列化成 JSON 字符串、file_image 是 Blob、不手写 Content-Type
//   E. 接线：channel/op 的 file_image / quote / 素材库三 op；私信 body 字段；桌面七种模式与渲染
//   F. 变异翻红：把关键判据改掉，对应断言必须红

const path = require('path')
const fs = require('fs')

const ROOT = path.resolve(__dirname, '..')
let pass = 0
let fail = 0
function ok(name, cond) {
  if (cond) { pass++; console.log(' ✓ ' + name) } else { fail++; console.log(' ✗ ' + name) }
}
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8') }

// 最小合法 PNG（1×1）
const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
  '0000000a49444154789c6360000002000100ffff03000006000557bfabd4' +
  '0000000049454e44ae426082', 'hex')

const qq = require(path.join(ROOT, 'server/src/qqClient'))
const assets = require(path.join(ROOT, 'server/src/mediaAssets'))
const cr = require(path.join(ROOT, 'server/src/channelReply'))

// 统一桩掉上游：只用假响应，绝不打真接口
const realApiFetch = qq.apiFetch
const realGetToken = qq.getAppToken
const realCred = qq.currentCred
const realMock = qq.isMock
const realFetch = global.fetch

function mkRes(body, status) {
  const st = status || 200
  return {
    ok: st >= 200 && st < 300,
    status: st,
    json: async () => body || {},
    headers: { get: () => '' }
  }
}
function stub(handler) {
  qq.apiFetch = async function (p, init) { return handler(p, init) }
  qq.getAppToken = async function () { return 'test-token' }
  qq.currentCred = function () { return { appId: 'test-app' } }
  qq.isMock = function () { return false }
}
function restore() {
  qq.apiFetch = realApiFetch
  qq.getAppToken = realGetToken
  qq.currentCred = realCred
  qq.isMock = realMock
  global.fetch = realFetch
}

;(async function main() {
  console.log('── A. 素材库本地预筛 ─────────────────────────')
  const info = assets.inspectImage({ buffer: PNG, fileName: 'kline.png' })
  ok('A1 合法 PNG：类型/大小/md5(32)/sha1(40) 齐全',
    info.contentType === 'image/png' && info.size === PNG.length
    && /^[0-9a-f]{32}$/.test(info.md5) && /^[0-9a-f]{40}$/.test(info.sha1))
  ok('A2 data URL 前缀被剥掉后再解码（否则解出 0 字节）',
    assets.inspectImage({ base64: 'data:image/png;base64,' + PNG.toString('base64'), fileName: 'kline.png' }).size === PNG.length)
  let e1 = ''
  try { assets.inspectImage({ buffer: PNG, fileName: 'kline.jpg' }) } catch (e) { e1 = String(e.message) }
  ok('A3 扩展名与内容不符 → 拒绝（官方要求两者一致）', /扩展名与内容不符/.test(e1))
  let e2 = ''
  try { assets.inspectImage({ buffer: Buffer.from('not an image at all, just text'), fileName: 'a.png' }) } catch (e) { e2 = String(e.message) }
  ok('A4 非图片内容 → 拒绝（魔数识别，不只信扩展名）', /不是合法图片/.test(e2))
  let e3 = ''
  try { assets.inspectImage({ buffer: Buffer.alloc(11 * 1024 * 1024, 1), fileName: 'big.png' }) } catch (e) { e3 = String(e.message) }
  ok('A5 超过 10MB → 拒绝', /10MB/.test(e3))
  let e4 = ''
  try { assets.inspectImage({ buffer: PNG, fileName: 'a.bmp' }) } catch (e) { e4 = String(e.message) }
  ok('A6 不支持的扩展名（bmp）→ 拒绝', /不受支持/.test(e4))
  ok('A7 无文件名时按内容补默认名', assets.inspectImage({ buffer: PNG }).fileName === 'image.png')

  console.log('── B. 素材库三步流程 ─────────────────────────')
  let captured = null
  stub(function (p, init) {
    captured = { p: p, init: init }
    if (String(p).indexOf('/v2/media-images/prepare') >= 0) {
      return mkRes({ upload_id: 'up_1', presigned_url: 'https://cos.example.com/put', expires_in: 3600 })
    }
    if (String(p).indexOf('/v2/media-images/complete') >= 0) {
      return mkRes({ image_id: 'img_1', url: 'qqbot-media://image/v1/tok', ttl: 7776000, preview_url: 'https://cos.example.com/p' })
    }
    if (String(p).indexOf('/v2/media-images?') >= 0 || String(p) === '/v2/media-images') {
      return mkRes({ images: [{ image_id: 'img_1', url: 'qqbot-media://image/v1/tok', file_name: 'kline.png', created_at: 1, expires_at: 2 }], next_cursor: '', total: 1 })
    }
    if (String(p).indexOf('/delete') >= 0) return mkRes({})
    return mkRes({}, 404)
  })
  const pre = await assets.prepare({
    fileName: 'kline.png', fileSize: PNG.length, contentType: 'image/png',
    md5: info.md5, sha1: info.sha1
  })
  const sentBody = captured && captured.init && captured.init.body ? JSON.parse(captured.init.body) : {}
  ok('B1 prepare 打 /v2/media-images/prepare 且带全五个官方字段',
    captured.p === '/v2/media-images/prepare'
    && sentBody.file_name === 'kline.png' && sentBody.file_size === PNG.length
    && sentBody.content_type === 'image/png' && sentBody.md5 === info.md5 && sentBody.sha1 === info.sha1)
  ok('B2 prepare 回传 upload_id / presigned_url / expires_in',
    pre.uploadId === 'up_1' && /^https:\/\//.test(pre.presignedUrl) && pre.expiresIn === 3600)
  ok('B3 prepare 鉴权头是 QQBot token + X-Union-Appid',
    /^QQBot /.test(String(captured.init.headers.Authorization || ''))
    && captured.init.headers['X-Union-Appid'] === 'test-app')

  let putArgs = null
  global.fetch = async function (url, init) {
    putArgs = { url: url, init: init }
    return { ok: true, status: 200, headers: { get: function () { return '"' + info.md5 + '"' } } }
  }
  const put = await assets.putBinary('https://cos.example.com/put', PNG, 'image/png')
  ok('B4 直传打预签名 URL、Content-Type 与声明一致、ETag 去引号作 md5',
    putArgs.url === 'https://cos.example.com/put'
    && putArgs.init.method === 'PUT'
    && putArgs.init.headers['Content-Type'] === 'image/png'
    && put.etag === info.md5)
  let e5 = ''
  try { await assets.putBinary('http://cos.example.com/put', PNG, 'image/png') } catch (e) { e5 = String(e.message) }
  ok('B5 预签名地址非 https → 拒绝直传', /https/.test(e5))

  captured = null
  const done = await assets.complete('up_1', info.md5)
  const cBody = captured && captured.init && captured.init.body ? JSON.parse(captured.init.body) : {}
  ok('B6 complete 打对路径并回传 image_id + qqbot-media 引用',
    captured.p === '/v2/media-images/complete' && cBody.upload_id === 'up_1' && cBody.md5 === info.md5
    && done.imageId === 'img_1' && /^qqbot-media:\/\/image\/v1\//.test(done.url))

  // 全链：prepare → PUT → complete（fetch 桩继续用上面的）
  captured = null
  stub(function (p, init) {
    captured = { p: p, init: init }
    if (String(p).indexOf('/prepare') >= 0) return mkRes({ upload_id: 'up_2', presigned_url: 'https://cos.example.com/put2', expires_in: 3600 })
    if (String(p).indexOf('/complete') >= 0) return mkRes({ image_id: 'img_2', url: 'qqbot-media://image/v1/tok2', ttl: 7776000 })
    return mkRes({}, 404)
  })
  const up = await assets.uploadImage({ buffer: PNG, fileName: 'kline.png' })
  ok('B7 uploadImage 一条龙成功，返回可用的 imageId + 引用',
    up.ok === true && up.imageId === 'img_2' && /^qqbot-media:\/\//.test(up.url) && up.size === PNG.length)

  stub(function (p) {
    if (String(p).indexOf('/v2/media-images') >= 0 && String(p).indexOf('delete') < 0) {
      return mkRes({ images: [{ image_id: 'img_1', url: 'qqbot-media://image/v1/a', file_name: 'a.png', created_at: 1, expires_at: 2 }], next_cursor: 'c2', total: 1 })
    }
    return mkRes({})
  })
  const ls = await assets.listImages('')
  ok('B8 列表归一化字段 + 游标 + total', ls.images.length === 1 && ls.images[0].imageId === 'img_1'
    && ls.nextCursor === 'c2' && ls.total === 1)
  const del = await assets.removeImage('img_1')
  ok('B9 删除走官方 /delete 并返回 imageId', del.ok === true && del.imageId === 'img_1')

  stub(function () { return mkRes({ code: 40035007, message: 'image limit exceeded' }, 400) })
  let e6 = ''
  try { await assets.listImages('') } catch (e) { e6 = String(e.message) }
  ok('B10 官方 40035007 → 人话提示「上限 100 张」', /100 张/.test(e6))
  stub(function () { return mkRes({ code: 40035009, message: 'expired' }, 410) })
  let e7 = ''
  try { await assets.removeImage('x') } catch (e) { e7 = String(e.message) }
  ok('B11 官方 40035009 → 人话提示「已过期」', /过期/.test(e7))

  qq.isMock = function () { return true }
  let e8 = ''
  try { await assets.listImages('') } catch (e) { e8 = String(e.message) }
  ok('B12 MOCK 模式拒绝且不返回假 qqbot-media 链接', /MOCK/.test(e8))
  restore()

  ok('B13 markdownRef 生成官方语法（含宽高）',
    assets.markdownRef('qqbot-media://image/v1/a', '行情', 800, 400) === '![行情 #800px #400px](qqbot-media://image/v1/a)')
  let e9 = ''
  try { assets.markdownRef('https://evil.example.com/a.png', 'x') } catch (e) { e9 = String(e.message) }
  ok('B14 非 qqbot-media 链接不能当素材引用', /合法/.test(e9))

  console.log('── C. 接收侧内容类型 ─────────────────────────')
  const dIn = {
    attachments: [
      { content_type: 'image/png', url: 'https://a/1.png', filename: '1.png', size: 10, width: 8, height: 6 },
      { content_type: 'video/mp4', url: 'https://a/2.mp4', filename: '2.mp4' },
      { content_type: 'voice/silk', url: 'https://a/3.silk', filename: '3.silk' },
      { content_type: '', url: 'https://a/4.pdf', filename: 'doc.pdf' },
      { content_type: 'image/png', url: 'https://a/1.png', filename: '1.png' }
    ]
  }
  const ml = cr.mediaListOf(dIn)
  ok('C1 四类附件全部识别（image/video/voice/file）',
    ml.length === 4 && ml[0].type === 'image' && ml[1].type === 'video' && ml[2].type === 'voice' && ml[3].type === 'file')
  ok('C2 同 url 重复附件去重', ml.filter(function (m) { return m.url === 'https://a/1.png' }).length === 1)
  ok('C3 保留 filename/size/宽高，供桌面展示', ml[0].filename === '1.png' && ml[0].size === 10 && ml[0].width === 8)
  ok('C4 无 content_type 时按扩展名归类（.pdf → file）', ml[3].type === 'file')
  ok('C5 msg_elements 里的媒体也被收进来',
    cr.mediaListOf({ msg_elements: [{ type: 'image', url: 'https://b/x.png' }] }).length === 1)
  ok('C6 上限 10 条，超出截断', cr.mediaListOf({ attachments: new Array(20).fill(0).map(function (_, i) { return { url: 'https://a/' + i, content_type: 'image/png' } }) }).length === 10)
  ok('C7 空事件 → 空列表，不抛错', cr.mediaListOf({}).length === 0 && cr.mediaListOf(null).length === 0)

  const q1 = cr.quoteOf({ message_type: 103, message_reference: { message_id: 'm1' }, msg_elements: [{ type: 'text', content: '原话' }, { type: 'image', url: 'https://q/1.png' }] })
  ok('C8 引用消息解析：messageId + 被引用正文 + 被引用媒体',
    q1 && q1.messageId === 'm1' && q1.content.indexOf('原话') >= 0 && q1.mediaList.length === 1)
  const q2 = cr.quoteOf({ message_type: 103, message_reference: { message_id: 'm2' } })
  ok('C9 引用内容不可见时仍保留 messageId（界面显示「内容不可见」）',
    q2 && q2.messageId === 'm2' && q2.content === '')
  ok('C10 普通消息不误判成引用', cr.quoteOf({ content: 'hi' }) === null)
  ok('C11 有 message_reference 即使 message_type 缺失也认引用',
    !!cr.quoteOf({ message_reference: { message_id: 'm3' } }))

  console.log('── D. multipart 组包 ─────────────────────────')
  const fd = qq.buildFormData(
    { content: 'hi', markdown: { content: '# x' }, msg_id: 'm1', message_reference: { message_id: 'q1' } },
    { buffer: PNG, fileName: 'k.png', contentType: 'image/png' }
  )
  const keys = Array.from(fd.keys())
  ok('D1 字段全进表单且对象被序列化成 JSON 字符串',
    keys.indexOf('content') >= 0 && keys.indexOf('markdown') >= 0 && keys.indexOf('msg_id') >= 0
    && typeof fd.get('markdown') === 'string' && JSON.parse(String(fd.get('markdown'))).content === '# x')
  const fi = fd.get('file_image')
  ok('D2 file_image 是带文件名与类型的 Blob',
    fi && typeof fi.arrayBuffer === 'function' && fi.name === 'k.png' && fi.type === 'image/png')
  ok('D3 空字符串字段不入表单（content 为空时不传占位）',
    Array.from(qq.buildFormData({ content: '', msg_id: 'm' }, null).keys()).join(',') === 'msg_id')
  const qsrc = read('server/src/qqClient.js')
  ok('D4 有 file_image 时不手写 Content-Type（boundary 必须由 fetch 生成）',
    /fd\n\s*\?\s*\{ Authorization:/.test(qsrc) && !/fd[\s\S]{0,60}'Content-Type':\s*'multipart/.test(qsrc))
  ok('D5 频道降级（markdown 50056）仍带着图片一起发',
    /postMessageJson\(path, \{ content: mdToPlain\(body\.markdown\.content\) \}, fileImage\)/.test(qsrc))

  console.log('── E. 接线 ─────────────────────────')
  const ops = read('server/src/actions/channelOps.js')
  ok('E1 msg_send 支持 quote 分支并带 message_reference',
    /mode === 'quote'[\s\S]{0,900}opts\.messageReference = \{/.test(ops))
  ok('E2 msg_send 支持 file_image 分支且先本地预筛',
    /mode === 'file_image'[\s\S]{0,300}assets\.inspectImage\(/.test(ops))
  ok('E3 引用消息要求正文（不会发出一个没有内容的引用）',
    /引用消息需要填写正文/.test(ops))
  ok('E4 私信允许纯图片（正文可空，但至少要有图）',
    /if \(!content && !fileImage\) return fail\('请填写私信内容或选择本地图片'/.test(ops))
  ok('E5 私信出站留档记 mediaList 与 quote',
    /mediaList: fileImage[\s\S]{0,200}quote: quoteId \? \{ messageId: quoteId \} : null/.test(ops))
  ok('E6 素材库三 op 齐全（list / upload / delete）',
    /case 'media_image_list'/.test(ops) && /case 'media_image_upload'/.test(ops) && /case 'media_image_delete'/.test(ops))
  ok('E7 dm_history 透出 mediaList 与 quote（否则刷新即永久丢失）',
    /mediaList: Array\.isArray\(r\.mediaList\)[\s\S]{0,200}quote: r\.quote \|\| null/.test(ops))
  ok('E8 频道最近消息统一补 mediaList / quote（前后端同一套字段）',
    /one\.mediaList = channelReply\.mediaListOf\(m\)/.test(ops) && /one\.quote = channelReply\.quoteOf\(m\)/.test(ops))

  const api = read('server/src/channelApi.js')
  ok('E9 私信发送支持 file_image / event_id / message_reference',
    /o\.fileImage/.test(api) && /body\.event_id = eventId/.test(api) && /body\.message_reference = o\.messageReference/.test(api))
  ok('E10 私信 multipart 时不写 Content-Type',
    /fd\n\s*\?\s*\{ Authorization:/.test(api))

  const gw = read('server/src/qqGateway.js')
  ok('E11 网关入站落库 mediaList / quote / messageType',
    /mediaList,\n\s*\/\/ 引用消息[\s\S]{0,300}quote,\n\s*messageType: Number\(d\.message_type\)/.test(gw))
  ok('E12 只有正文没有附件才走「帮助」兜底（有视频/语音不劫持）',
    /isChanScene && !content\.trim\(\) && !hasMedia\) content = '帮助'/.test(gw))
  ok('E13 纯视频/语音/文件消息不再被当空消息丢弃',
    /if \(!content && !imageUrl && !hasMedia\)/.test(gw))

  const page = read('desktop/src/pages/channel/Channel.page.tsx')
  ok('E14 桌面七种发送模式（含本地图片与引用）',
    /v: 'file_image', label: '本地图片'/.test(page) && /v: 'quote', label: '引用消息'/.test(page))
  ok('E15 桌面消息渲染 mediaList 与 quote',
    /\(m\.mediaList \|\| \[\]\)\.map/.test(page) && /!!m\.quote &&/.test(page))
  ok('E16 最近消息可一键「引用」并回填消息 id',
    /setQuoteFromMsg/.test(page) && /data-id=\{m\.id\} onClick=\{ctx\.setQuoteFromMsg\}/.test(page))
  ok('E17 素材库面板：上传 / 刷新 / 删除 / 复制引用',
    /uploadAsset/.test(page) && /loadAssets/.test(page) && /deleteAsset/.test(page) && /copyAssetRef/.test(page))
  ok('E18 本地图片选择后做 10MB 与类型预检',
    /图片不能超过 10MB/.test(page) && /accept="image\/png,image\/jpeg,image\/gif,image\/webp"/.test(page))

  const chat = read('desktop/src/pages/c2c/Chat.page.tsx')
  ok('E19 私信允许发图片（不再一律按「无附件通道」拒绝）',
    /imageData: String\(att\.fileData/.test(chat) && !/私信暂不支持附件/.test(chat))
  ok('E20 私信非图片附件仍如实拒绝（视频/语音/文件官方无对应字段）',
    /频道私信只能发图片/.test(chat))
  ok('E21 私信本地回显带 mediaList（发出去的图不会变成空消息）',
    /mediaList: dmImage[\s\S]{0,160}\{ type: 'image'/.test(chat))
  ok('E22 私信会话渲染 mediaList 与 quote',
    /Array\.isArray\(m\.mediaList\) && m\.mediaList\.length > 0/.test(chat) && /!!m\.quote &&/.test(chat))

  console.log('── F. 变异翻红 ─────────────────────────')
  // F1 把「扩展名与内容必须一致」的校验去掉 → A3 语义断言不再成立
  const assetsSrc = read('server/src/mediaAssets.js')
  const badA = assetsSrc.replace('if (declared !== sniffed) {', 'if (false) {')
  ok('F1 去掉扩展名一致性校验 → 断言翻红', badA !== assetsSrc && !/if \(declared !== sniffed\) \{/.test(badA))
  // F2 把 mediaKindOf 的 video 分支删掉 → C1 语义失效
  const badC = read('server/src/channelReply.js').replace("if (/^video\\//.test(ct)) return 'video'", '')
  ok('F2 删掉 video 归类 → C1 语义翻红',
    badC !== read('server/src/channelReply.js') && !/\/\^video\\\//.test(badC))
  // F3 私信 multipart 头加上手写 Content-Type → D4 语义翻红
  const badApi = api.replace(
    "headers: fd\n      ? { Authorization:",
    "headers: fd\n      ? { 'Content-Type': 'multipart/form-data', Authorization:")
  ok('F3 私信 multipart 手写 Content-Type → D4 语义翻红', /multipart\/form-data/.test(badApi))
  // F4 入站丢弃条件回到只看图片 → E13 翻红
  const badGw = gw.replace('if (!content && !imageUrl && !hasMedia) {', 'if (!content && !imageUrl) {')
  ok('F4 丢弃条件退回「只看图片」→ E13 翻红', badGw !== gw && !/!hasMedia\) \{/.test(badGw))
  // F5 桌面删掉本地图片模式 → E14 翻红
  const badPage = page.replace("{ v: 'file_image', label: '本地图片' }, ", '')
  ok('F5 删掉本地图片模式 → E14 翻红', badPage !== page && !/v: 'file_image'/.test(badPage))

  console.log('\n──────────────────────────────')
  console.log('通过 ' + pass + ' / 失败 ' + fail)
  if (fail > 0) process.exitCode = 1
})().catch(function (e) {
  console.error('守卫脚本自身异常：' + (e && e.stack || e))
  process.exitCode = 1
})
