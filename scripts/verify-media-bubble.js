// 守卫：富媒体图片/语音在桌面气泡里真显示（发送 → 留档 → 读回 → 渲染 → 变异翻红）
// node scripts/verify-media-bubble.js
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ROOT = path.resolve(__dirname, '..')
const SRV = path.join(ROOT, 'server', 'src')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
let pass = 0, fail = 0
function ok(n, c, x) {
  if (c) { pass++; console.log('  ok  ' + n) }
  else { fail++; console.log('  NG  ' + n + (x ? ' -> ' + x : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function collOf(store) {
  return (name) => ({
    insertOne: async (d) => { (store[name] = store[name] || []).push(d) },
    find: () => ({ toArray: async () => (store[name] || []).slice() }),
    findOne: async () => null, updateOne: async () => ({})
  })
}
let ts = null
try { ts = require('typescript') } catch (e) {
  try { ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript')) } catch (e2) { ts = null }
}
function loadTs(code, deps) {
  const js = ts.transpileModule(code, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true
    }
  }).outputText
  const box = {
    module: { exports: {} }, exports: {}, console,
    Date, Math, JSON, Number, String, Array, Object, Map, Set, RegExp, Error,
    require: (n) => { if (deps[n]) return deps[n]; throw new Error('require ' + n) }
  }
  box.exports = box.module.exports
  vm.runInNewContext(js, box, { timeout: 5000 })
  return box.module.exports
}
async function main() {
  section('A. 留档副本构造')
  const pvMod = require(path.join(SRV, 'mediaPreview.js'))
  const p1 = pvMod.mediaPreviewOf({ fileType: 1, fileData: 'data:image/png;base64,' + B64, fileName: '校园.png' })
  ok('A1 data URI 拆出 mime 与纯 base64', p1.mime === 'image/png' && p1.data === B64 && p1.fileType === 1)
  ok('A2 摘要带文件名', pvMod.richLabelOf({ fileType: 1, fileName: '校园.png' }) === '[富媒体] 校园.png')
  const p2 = pvMod.mediaPreviewOf({ fileType: 3, fileData: B64, mime: 'audio/mpeg' })
  ok('A3 语音裸 base64 留档', p2.data === B64 && p2.mime === 'audio/mpeg' && p2.fileType === 3)
  ok('A4 https 图片留 imageUrl', pvMod.mediaPreviewOf({ fileType: 1, url: 'https://a.com/x.jpg' }).imageUrl === 'https://a.com/x.jpg')
  ok('A5 明文 http 不进 imageUrl', !pvMod.mediaPreviewOf({ fileType: 1, url: 'http://a.com/x.jpg' }).imageUrl)
  ok('A6 非 http 协议不进 url', !pvMod.mediaPreviewOf({ fileType: 1, url: 'data:text/html,x' }).url)
  ok('A7 超大内容不留档', pvMod.mediaPreviewOf({ fileType: 3, fileData: 'A'.repeat(pvMod.MAX_PREVIEW_B64 + 5) }).data === '')

  section('B. 发送成功 ⇒ 库里有可显示副本（真跑 + 读回）')
  const qq = require(path.join(SRV, 'qqClient.js'))
  const media = require(path.join(SRV, 'actions', 'media.js'))
  const hs = {}
  media.regAll((n, f) => { hs[n] = f })
  const origSend = qq.sendUrlMedia
  qq.sendUrlMedia = async () => ({ ok: true, configured: true, data: { message_id: 'm1', file_uuid: 'u1' } })
  try {
    const U = { uid: 'u1', botAppId: '1903406947' }
    const gs = {}
    const r = await hs['media/send_url']({
      payload: { targetType: 'group', targetId: 'g1', fileType: 3, fileData: B64, mime: 'audio/mpeg', fileName: '义勇军进行曲' },
      user: U, coll: collOf(gs)
    })
    const g = (gs.group_messages || [])[0] || {}
    ok('B1 群消息落库', (gs.group_messages || []).length === 1 && g.direction === 'out' && g.groupOpenid === 'g1')
    ok('B2 落库含 fileType + base64 + mime', g.msgType === 'media' && g.mediaPreview && g.mediaPreview.data === B64 && g.mediaPreview.mime === 'audio/mpeg')
    ok('B3 messageId 与归属键正确', g.msgId === 'm1' && g.botAppId === U.botAppId)
    ok('B4 回执带同源预览（前端即时回显）', (r.data || {}).mediaPreview && String((r.data || {}).content || '').indexOf('义勇军进行曲') >= 0)
    const groups = require(path.join(SRV, 'actions', 'groups.js'))
    const gh = {}
    groups.regAll((n, f) => { gh[n] = f })
    const back = await gh['group/messages']({ user: U, payload: { groupOpenid: 'g1' }, coll: collOf(gs) })
    const row = ((back.data || {}).list || [])[0] || {}
    ok('B5 真实历史接口能读回 base64（桌面不再只有一行字）', row.mediaPreview && row.mediaPreview.data === B64 && row.msgType === 'media')
    const cs = {}
    await hs['media/send_url']({
      payload: { targetType: 'c2c', targetId: 'u2', url: 'https://a.com/x.png', fileType: 1, fileData: B64, fileName: '校园.png' },
      user: U, coll: collOf(cs)
    })
    const c = (cs.c2c_history || [])[0] || {}
    ok('B6 单聊兜底通道也留档', c.msgType === 'media' && c.mediaPreview && c.mediaPreview.data === B64 && c.ownerUserId === U.uid)
  } finally { qq.sendUrlMedia = origSend }

  section('C. 单聊主通道接线')
  const c2cSrc = read('server/src/actions/c2c.js')
  ok('C1 发送落库带 mediaPreview', /mediaPreview:\s*pv/.test(c2cSrc))
  ok('C2 取自 mediaPreviewOf(payload)', /mediaPreviewOf\(payload\)/.test(c2cSrc))
  ok('C3 图片同时写 imageUrl', /imageUrl:\s*\(pv && pv\.imageUrl\)/.test(c2cSrc))

  section('D. 气泡真渲染')
  const D = path.join(ROOT, 'desktop', 'node_modules')
  const React = require(path.join(D, 'react'))
  const RDS = require(path.join(D, 'react-dom/server'))
  const jsx = { 'react': React, 'react/jsx-runtime': require(path.join(D, 'react/jsx-runtime')) }
  const bubbleSrc = read('desktop/src/components/MediaBubble.tsx')
  const B = loadTs(bubbleSrc, jsx)
  ok('D1 TSX 可真跑', !!B && typeof B.default === 'function')
  const render = (m) => RDS.renderToStaticMarkup(React.createElement(B.default, { m }))
  const au = render({ msgType: 'media', content: '[富媒体] 义勇军进行曲', mediaPreview: { fileType: 3, data: B64, mime: 'audio/mpeg' } })
  ok('D2 语音渲染可播放 audio', /<audio/.test(au) && au.indexOf('data:audio/mpeg;base64,' + B64) >= 0, au.slice(0, 180))
  ok('D3 有原件不再叠加占位文案', au.indexOf('[富媒体]') < 0)
  const im = render({ msgType: 'media', content: '[富媒体] 校园.png', mediaPreview: { fileType: 1, data: B64, mime: 'image/png' } })
  ok('D4 图片渲染 img', /<img/.test(im) && im.indexOf('data:image/png;base64,' + B64) >= 0, im.slice(0, 180))
  const vi = render({ msgType: 'media', content: '[富媒体] 视频', mediaPreview: { fileType: 2, data: B64, mime: 'video/mp4' } })
  ok('D5 视频渲染 video', /<video/.test(vi))
  const oldHtml = render({ msgType: 'media', content: '[富媒体] 老记录' })
  ok('D6 老记录如实提示没有原件', oldHtml.indexOf('老记录') >= 0 && oldHtml.indexOf('历史记录没有保存原件') >= 0)

  section('E. 接线与 CSP')
  const chat = read('desktop/src/pages/c2c/Chat.page.tsx')
  ok('E1 气泡挂上 MediaBubble', /<MediaBubble m=\{m\} \/>/.test(chat))
  ok('E2 有原件时关掉占位文案', /mediaKindOf\(m\) && mediaSrcOf\(m\) \? null/.test(chat))
  ok('E3 群发送传 fileName + mime', /fileName:\s*String\(m\.name/.test(chat) && /mime:\s*String\(m\.mime/.test(chat))
  const csp = read('desktop/vite.config.ts')
  ok('E4 CSP 放行 media-src data:', /media-src 'self' data: blob:/.test(csp))
  const gs2 = read('server/src/actions/groups.js')
  ok('E5 历史接口透出 mediaPreview', /mediaPreview:\s*r\.mediaPreview \|\| null/.test(gs2))

  section('F. 变异翻红')
  function red(name, code, probe) {
    let m = null
    try { m = loadTs(code, jsx) } catch (e) { m = null }
    ok(name, m ? probe(m) === false : false)
  }
  red('F1 删 audio 分支 ⇒ D2 翻红',
    bubbleSrc.replace("if (ft === 3) return 'audio'", "if (ft === 3) return ''"),
    (M) => /<audio/.test(RDS.renderToStaticMarkup(React.createElement(M.default, { m: { msgType: 'media', mediaPreview: { fileType: 3, data: B64 } } }))))
  red('F2 不构造 data URI ⇒ D2 翻红',
    bubbleSrc.replace("return SAFE_DATA.test(built) ? built : ''", 'return built'),
    (M) => M.mediaSrcOf({ mediaPreview: { fileType: 3, data: B64 } }) === '')
  const pvm = fs.readFileSync(path.join(SRV, 'mediaPreview.js'), 'utf8')
    .replace("const data = b64.length <= MAX_PREVIEW_B64 ? b64 : ''", "const data = ''")
  const box = { module: { exports: {} }, exports: {}, console, String, Number, RegExp, Error }
  box.exports = box.module.exports
  vm.runInNewContext(pvm, box, { timeout: 5000 })
  ok('F3 不留 base64 ⇒ A1 翻红', box.module.exports.mediaPreviewOf({ fileType: 1, fileData: 'data:image/png;base64,' + B64 }).data === '')
  const muts = [
    ['F4 前端不挂组件 ⇒ E1 翻红', chat, '<MediaBubble m={m} />', 'null', /<MediaBubble m=\{m\} \/>/],
    ['F5 单聊不留档 ⇒ C1 翻红', c2cSrc, 'mediaPreview: pv,', 'mediaPreview: null,', /mediaPreview:\s*pv/],
    ['F6 历史接口不透出 ⇒ E5 翻红', gs2, 'mediaPreview: r.mediaPreview || null,', 'mediaPreview: null,', /mediaPreview:\s*r\.mediaPreview \|\| null/],
    ['F7 CSP 不放 data: ⇒ E4 翻红', csp, "media-src 'self' data: blob:", "media-src 'self' blob:", /media-src 'self' data: blob:/]
  ]
  for (const [n, src, from, to, re] of muts) {
    const v = src.replace(from, to)
    ok(n, v !== src && !re.test(v))
  }
  console.log('\n合计：' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) process.exitCode = 1
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
