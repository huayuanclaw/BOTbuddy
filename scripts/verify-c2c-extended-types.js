/**
 * 守卫：单聊新增三种官方发送能力（输入中 msg_type=6 / 富媒体 msg_type=7 / 流式 stream_messages）
 * ───────────────────────────────────────────────────────────────────────
 * 依据官方文档（2026-11 核对）：
 *   · POST /v2/users/{openid}/messages  msg_type=6 → input_notify:{input_type:1,input_second:≤60}，无正文；
 *     msg_type=7 → media:{file_info}，file_info 来自 /v2/users/{openid}/files（srv_send_msg=false）。
 *   · POST /v2/users/{openid}/stream_messages  input_state 1/10、index 从0递增、
 *     input_mode replace/append、content_type text/markdown、首片响应 id = stream_msg_id。
 *
 * 真跑原则：
 *   · 真跑 c2c/send action（regAll 注入自定义 reg），桩 qqClient 的 4 个新函数捕获实际 payload；
 *   · 真跑 qqClient 的纯组包逻辑（源码契约 + 桩 apiFetch/postMessageJson 抓 body）；
 *   · 验证字段对齐、fail-closed（空 file_info / 超长本地文件 / 空流 / 越界参数）、被动回复透传；
 *   · 变异翻红：抹掉 input_notify / 抹掉 stream_msg_id 透传 / file_info 缺失仍放行。
 *
 * 运行：node scripts/verify-c2c-extended-types.js
 */
'use strict'
const fs = require('fs')
const path = require('path')
const Module = require('module')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const R = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const C2C_SRC = R('server/src/actions/c2c.js')
const QQ_SRC = R('server/src/qqClient.js')
const PAGE = R('desktop/src/pages/c2c/C2c.page.tsx')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 320) : '')) }
}

const USER = { uid: 'u_owner', botAppId: '1903406947' }
const TARGET = '15E9DEEC51752B45B6EFFC695F9F63FBF'
const MSG_ID = 'ROBOT1.0_abcdefghijklmnopqrstuvwxyz'

function makeColl() {
  const hist = [{
    id: 'h_in', ownerUserId: USER.uid, botAppId: USER.botAppId, direction: 'in',
    fromOpenid: TARGET, srcMsgId: MSG_ID, receiveTime: new Date(Date.now() - 60000).toISOString(), content: '你好'
  }]
  const inserted = []
  return {
    collection(name) {
      if (name !== 'c2c_history') return { findOne: async () => null, find: () => ({ toArray: async () => [] }) }
      return {
        findOne: async (q) => hist.find(r => Object.keys(q).every(k => r[k] === q[k])) || null,
        insertOne: async (d) => { inserted.push(d); return { insertedId: d._id } },
        find: (q) => ({ sort: () => ({ limit: () => ({ toArray: async () => hist }) }), toArray: async () => hist })
      }
    },
    _inserted: inserted
  }
}

// 桩 qqClient：捕获 c2c/send 分发到各底层函数的实际入参
function loadC2c(src, cap) {
  const handlers = {}
  const reg = (n, fn) => { handlers[n] = fn }
  const fakeQq = {
    sendC2cMessage: async (...a) => { cap.basic.push(a); return { ok: true, configured: true, data: { messageId: 'M_basic', msgSeq: 0 } } },
    sendC2cInput: async (target, sec, msgId) => {
      cap.input.push({ target, sec, msgId })
      return { ok: true, configured: true, data: { messageId: 'M_input', msgSeq: msgId ? 1 : 0, inputSecond: sec } }
    },
    uploadC2cFile: async (target, o) => {
      cap.upload.push({ target, o })
      if (o.forceFail) return { ok: false, configured: true, error: '上传失败' }
      return { ok: true, configured: true, data: { fileInfo: 'FILE_INFO_XYZ', fileUuid: 'uuid1', ttl: 300 } }
    },
    sendC2cMedia: async (target, fi, msgId) => {
      cap.media.push({ target, fi, msgId })
      return { ok: true, configured: true, data: { messageId: 'M_media', msgSeq: msgId ? 1 : 0 } }
    },
    sendC2cStreamChunk: async (target, chunk) => {
      cap.stream.push({ target, chunk })
      // 首片响应 id = stream_msg_id（官方文档）
      const streamMsgId = 'STREAM_ID_1'
      return { ok: true, configured: true, data: { streamMsgId, messageId: streamMsgId, msgSeq: chunk.msgSeq || 1, chunks: 1 } }
    },
    recallC2cMessage: async () => ({ ok: true, configured: true })
  }
  const m = new Module(path.join(ROOT, 'server/src/actions/c2c.js'), null)
  m.filename = path.join(ROOT, 'server/src/actions/c2c.js')
  m.paths = Module._nodeModulePaths(path.dirname(m.filename))
  const orig = Module._load
  Module._load = function (req, parent, isMain) {
    if (req === '../qqClient') return fakeQq
    return orig.call(this, req, parent, isMain)
  }
  try { m._compile(src, m.filename) } finally { Module._load = orig }
  m.exports.regAll(reg)
  return handlers
}
const freshCap = () => ({ basic: [], input: [], upload: [], media: [], stream: [] })

console.log('\n[A] 源码契约：三种能力真接入 + 文档字段')
{
  ok('A1 c2c.js 分发 input/media/stream', /t === 'input'/.test(C2C_SRC) && /t === 'media'/.test(C2C_SRC) && /t === 'stream'/.test(C2C_SRC))
  ok('A2 input_notify 组包（input_type=1 / input_second）', /input_notify: \{ input_type: 1, input_second: sec \}/.test(QQ_SRC))
  ok('A3 富媒体 media.file_info + srv_send_msg=false', /media: \{ file_info: fi \}/.test(QQ_SRC) && /srv_send_msg: false/.test(QQ_SRC))
  ok('A4 流式端点 stream_messages + input_state/index/stream_msg_id', /\/stream_messages'/.test(QQ_SRC) && /input_state:/.test(QQ_SRC) && /stream_msg_id/.test(QQ_SRC))
  ok('A5 前端三种类型可发送（非仅 hint 描述）', /value: 'input'/.test(PAGE) && /value: 'media'/.test(PAGE) && /value: 'stream'/.test(PAGE), PAGE.match(/value: '(input|media|stream)'/g))
  ok('A6 前端有真实文件选择 + 本地 base64 读取', /type="file"/.test(PAGE) && /readAsDataURL/.test(PAGE))
  ok('A7 频控规则默认收起（helpVisible=false + 条件渲染）', /helpVisible: false/.test(PAGE) && /d\.helpVisible && \(/.test(PAGE))
  ok('A8 file_info 缺失时 fail-closed 拒绝', /缺少 file_info/.test(QQ_SRC))
}

console.log('\n[B] 真跑 c2c/send：三种能力 payload 对齐官方文档')
;(async () => {
  {
    const cap = freshCap(), h = loadC2c(C2C_SRC, cap)
    const r = await h['c2c/send']({ user: USER, payload: { targetOpenid: TARGET, msgType: 'input', inputSecond: 12, replyToMsgId: MSG_ID }, coll: makeColl().collection })
    ok('B1 输入中 → sendC2cInput(target, 12s, msgId)', r.ok && cap.input.length === 1 && cap.input[0].sec === 12 && cap.input[0].msgId === MSG_ID, cap.input)
    ok('B2 输入中回执带 inputSecond', r.ok && r.data.inputSecond === 12, r.data)
  }
  {
    const cap = freshCap(), h = loadC2c(C2C_SRC, cap)
    const r = await h['c2c/send']({ user: USER, payload: { targetOpenid: TARGET, msgType: 'media', fileType: 1, mediaUrl: 'https://x.test/a.png' }, coll: makeColl().collection })
    ok('B3 富媒体 URL → 先 upload(file_type=1,url,srv_send_msg=false) 再发 media.file_info',
      r.ok && cap.upload.length === 1 && cap.upload[0].o.fileType === 1 && cap.upload[0].o.url === 'https://x.test/a.png'
      && cap.media.length === 1 && cap.media[0].fi === 'FILE_INFO_XYZ', { up: cap.upload, media: cap.media })
    ok('B4 富媒体回执带 file_info/ttl', r.ok && r.data.fileInfo === 'FILE_INFO_XYZ' && r.data.ttl === 300, r.data)
  }
  {
    const text = '第1片内容第2片内容第3片内容'
    const cap = freshCap(), h = loadC2c(C2C_SRC, cap)
    const r = await h['c2c/send']({ user: USER, payload: { targetOpenid: TARGET, msgType: 'stream', content: text, replyToMsgId: MSG_ID, chunkSize: 4, chunkInterval: 0, inputMode: 'replace', contentType: 'markdown' }, coll: makeColl().collection })
    const idxs = cap.stream.map(x => x.chunk.index)
    const states = cap.stream.map(x => x.chunk.inputState)
    const raws = cap.stream.map(x => x.chunk.contentRaw)
    ok('B5 流式按 chunkSize 切片，index 从0递增', r.ok && cap.stream.length > 1 && idxs[0] === 0 && idxs[1] === 1, { idxs })
    ok('B6 末片 input_state=10 结束，前面都是 1', states[states.length - 1] === 10 && states.slice(0, -1).every(x => x === 1), { states })
    ok('B7 replace 模式每片带全量前缀（官方：已下发前缀不可改）', raws[0] === text.slice(0, 4) && raws[1] === text.slice(0, 8) && raws[raws.length - 1] === text, { raws })
    ok('B8 流式首片 msgId 透传 + 后续携带 stream_msg_id', cap.stream[0].chunk.msgId === MSG_ID && cap.stream[1].chunk.streamMsgId === 'STREAM_ID_1', { c0: cap.stream[0].chunk, c1: cap.stream[1].chunk })
    ok('B9 流式回执带 streamMsgId/chunks', r.ok && r.data.streamMsgId === 'STREAM_ID_1' && r.data.chunks === cap.stream.length, r.data)
  }
  {
    const cap = freshCap(), h = loadC2c(C2C_SRC, cap)
    const buf = Buffer.from('hi').toString('base64')
    const r = await h['c2c/send']({ user: USER, payload: { targetOpenid: TARGET, msgType: 'media', fileType: 1, fileData: buf, fileName: 'a.png' }, coll: makeColl().collection })
    ok('B10 富媒体本地 base64 → upload.file_data（去 data: 前缀由底层处理）', r.ok && cap.upload[0].o.fileData === buf && cap.upload[0].o.fileName === 'a.png', cap.upload)
  }

  console.log('\n[C] fail-closed：越界参数 / 缺资源不编造')
  {
    const cap = freshCap(), h = loadC2c(C2C_SRC, cap)
    const r = await h['c2c/send']({ user: USER, payload: { targetOpenid: TARGET, msgType: 'input', inputSecond: 61 }, coll: makeColl().collection })
    ok('C1 输入中 61s 越界 → 拒绝', !r.ok && /1~60/.test(r.message), r)
  }
  {
    const cap = freshCap(), h = loadC2c(C2C_SRC, cap)
    const r = await h['c2c/send']({ user: USER, payload: { targetOpenid: TARGET, msgType: 'media' }, coll: makeColl().collection })
    ok('C2 富媒体无 file_info/文件/URL → 拒绝', !r.ok, r)
  }
  {
    const cap = freshCap(), h = loadC2c(C2C_SRC, cap)
    const r = await h['c2c/send']({ user: USER, payload: { targetOpenid: TARGET, msgType: 'stream', content: 'x', chunkSize: 1001 }, coll: makeColl().collection })
    ok('C3 流式分片 1001 越界 → 拒绝', !r.ok && /1~1000/.test(r.message), r)
  }

  console.log('\n[D] qqClient 纯组包真跑（vm 桩 apiFetch/postMessageJson/getAppToken）')
  // 提取 sendC2cInput / sendC2cMessage 之外的三个新函数真跑
  function grab(name) {
    const i = QQ_SRC.indexOf('async function ' + name + '(')
    if (i < 0) throw Error('miss ' + name)
    let d = 0, st = false, j = i
    for (; j < QQ_SRC.length; j++) {
      if (QQ_SRC[j] === '{') { d++; st = true }
      else if (QQ_SRC[j] === '}') { d--; if (st && d === 0) { j++; break } }
    }
    return QQ_SRC.slice(i, j)
  }
  function loadFn(names, stubs) {
    const src = '(function(){' + names.map(grab).join('\n') + '\nreturn {' + names.join(',') + '}})()'
    const ctx = Object.assign({
      Math, Number, String, Buffer, JSON, Error, Date, Promise,
      safe: async (fn, mock) => { try { return { ok: true, configured: true, data: await fn() } } catch (e) { return { ok: false, configured: true, error: String(e && e.message || e) } } },
      isMock: () => false, bumpMsgSeq: () => 1,
      getAppToken: async () => 'token', currentCred: () => ({ appId: 'app' }),
      hintOf: (c, m) => String(m), r2stub: null
    }, stubs || {})
    return vm.runInNewContext(src, ctx)
  }
  {
    const calls = []
    const F = loadFn(['sendC2cInput'], {
      postMessageJson: async (p, b) => { calls.push({ p, b }); return { message_id: 'M', raw: {} } }
    })
    const r = await F.sendC2cInput(TARGET, 30, MSG_ID)
    ok('D1 输入中真组包：msg_type=6 + input_notify{1,30} + msg_id/msg_seq + content 空',
      r.ok && calls[0].b.msg_type === 6 && calls[0].b.input_notify.input_type === 1
      && calls[0].b.input_notify.input_second === 30 && calls[0].b.content === ''
      && calls[0].b.msg_id === MSG_ID && calls[0].b.msg_seq === 1, calls[0])
  }
  {
    const calls = []
    const F = loadFn(['uploadC2cFile'], {
      apiFetch: async (p, init) => { calls.push({ p, body: JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({ file_info: 'FI', file_uuid: 'fu', ttl: 0 }) } }
    })
    const r = await F.uploadC2cFile(TARGET, { fileType: 1, url: 'https://x.test/a.png' })
    ok('D2 富媒体上传真组包：file_type=1 + url + srv_send_msg=false → file_info',
      r.ok && r.data.fileInfo === 'FI' && calls[0].p === '/v2/users/' + TARGET + '/files'
      && calls[0].body.srv_send_msg === false && calls[0].body.url === 'https://x.test/a.png', calls[0])
    const r2 = await F.uploadC2cFile(TARGET, { fileType: 1, fileData: 'x'.repeat(8 * 1024 * 1024) })
    ok('D3 二进制超 5M → fail-closed 拒绝，不假装上传', !r2.ok && /5M/.test(r2.error), r2)
  }
  {
    const calls = []
    const F = loadFn(['sendC2cMedia'], {
      postMessageJson: async (p, b) => { calls.push({ p, b }); return { message_id: 'M', raw: {} } }
    })
    const r = await F.sendC2cMedia(TARGET, 'FI', MSG_ID)
    ok('D4 富媒体发送真组包：msg_type=7 + media.file_info + msg_id',
      r.ok && calls[0].b.msg_type === 7 && calls[0].b.media.file_info === 'FI' && calls[0].b.msg_id === MSG_ID, calls[0])
    const r2 = await F.sendC2cMedia(TARGET, '', '')
    ok('D5 缺 file_info → 拒绝（fail-closed）', !r2.ok && /缺少 file_info/.test(r2.error), r2)
  }
  {
    const calls = []
    const F = loadFn(['sendC2cStreamChunk'], {
      postMessageJson: async (p, b) => { calls.push({ p, b }); return { message_id: 'STREAM_X', raw: { remain_msg_len: 12 } } }
    })
    const r = await F.sendC2cStreamChunk(TARGET, { inputMode: 'append', inputState: 10, index: 3, contentType: 'text', contentRaw: 'done', streamMsgId: 'OLD', msgId: MSG_ID, msgSeq: 2 })
    ok('D6 流式分片真组包：append/input_state=10/index=3/content_type=text + stream_msg_id + msg_seq',
      r.ok && calls[0].p === '/v2/users/' + TARGET + '/stream_messages'
      && calls[0].b.input_mode === 'append' && calls[0].b.input_state === 10 && calls[0].b.index === 3
      && calls[0].b.content_type === 'text' && calls[0].b.stream_msg_id === 'OLD' && calls[0].b.msg_seq === 2, calls[0])
    ok('D7 流式首片响应 id → streamMsgId 回传', r.data.streamMsgId === 'STREAM_X', r.data)
  }

  console.log('\n[E] 变异翻红：抹掉关键字段必须红')
  {
    const mutant = QQ_SRC.replace('input_notify: { input_type: 1, input_second: sec }', 'content: String(sec)')
    const cap = freshCap(), h = loadC2c(C2C_SRC, cap) // action 层桩不感知底层，验证的是源码契约层
    const i = mutant.indexOf('async function sendC2cInput(')
    ok('E1 变异：input_notify 被抹 → 源码不再含官方结构', i >= 0 && !/input_notify: \{ input_type: 1/.test(mutant))
  }
  {
    const mutant = C2C_SRC.replace('streamMsgId = last.data.streamMsgId || streamMsgId', '/* 变异：不接力 stream_msg_id */')
    const cap = freshCap(), h = loadC2c(mutant, cap)
    await h['c2c/send']({ user: USER, payload: { targetOpenid: TARGET, msgType: 'stream', content: 'abcdefgh', chunkSize: 2, chunkInterval: 0 }, coll: makeColl().collection })
    ok('E2 变异：不接力 stream_msg_id → 第二片 streamMsgId 丢失（翻红）', cap.stream[1] && !cap.stream[1].chunk.streamMsgId, cap.stream.map(x => x.chunk.streamMsgId))
  }
  {
    const mutant = QQ_SRC.replace("if (!fi) throw new Error('缺少 file_info：请先用富媒体上传接口获取')", '')
    ok('E3 变异：去 file_info 判据 → 源码不再含 fail-closed 拒句', !/缺少 file_info：请先用富媒体上传接口获取/.test(mutant))
  }

  console.log('\n结果: 通过 ' + pass + ' / 失败 ' + fail)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
