/**
 * 守卫：桌面端「百度识图 / 发图即识别」真实链路端到端验证
 * ─────────────────────────────────────────────────────────────
 * 背景：百度 Key 已在 /ai 保存「已配置」，但 serviceKeys 的 usage 明写
 *   「桌面端当前没有图片识别入口，不会发起百度上游请求」；qqGateway 又用
 *   if (!content) return 把纯图片消息整条丢弃 ⇒ 发花永远不识别。
 * 本守卫真跑 baiduVision + handleIncoming（假 fetch / 假 QQ / 假 DB），断言：
 *   · 真 token → 本机下载图片 → base64 直传百度 → 真结果才渲染卡片；
 *   · 纯图片 / 识图命令 / 最近图片反查都能被网关接住，且走 msg_type=2 Markdown；
 *   · 没 Key / 没图 / 下载失败 / 鉴权失败 / error_code / 0 结果全部如实，不假成功；
 *   · 明文 Key / Secret / token 不进回复；内网图片地址被拒；commandDefs 一字不改；
 *   · 12 组变异必须翻红（源码契约 + 真跑双判据，防假绿）。
 */
'use strict'

const fs = require('fs')
const path = require('path')
const Module = require('module')

const ROOT = path.resolve(__dirname, '..')
const P = {
  vision: 'server/src/baiduVision.js',
  gateway: 'server/src/qqGateway.js',
  svc: 'server/src/serviceKeys.js',
  apiKeys: 'server/src/actions/apiKeys.js',
  defs: 'server/src/data/commandDefs.js'
}
const raw = {}
const clean = {}
for (const k of Object.keys(P)) {
  const s = fs.readFileSync(path.join(ROOT, P[k]), 'utf8').replace(/\r\n/g, '\n')
  raw[k] = s
  clean[k] = stripJsComments(s)
}

// 状态机剔注释：跳字符串 + 正则字面量（否则正则里的引号会让否定断言拿注释自命中）
function stripJsComments(src) {
  let out = '', i = 0, state = 'code', quote = '', inClass = false
  const likelyRegex = function () {
    let j = out.length - 1
    while (j >= 0 && /\s/.test(out[j])) j--
    const p = j >= 0 ? out[j] : ''
    if (p === '') return true
    if ('=([{,:;!?&|+-*%~^<>'.indexOf(p) >= 0) return true
    return /(?:return|typeof|case|delete|void|throw|in|of|new)\s$/.test(out.slice(Math.max(0, out.length - 14)))
  }
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; i += 2; continue }
      if (c === '/' && n === '*') { state = 'block'; i += 2; continue }
      if (c === "'" || c === '"' || c === '`') { state = 'string'; quote = c; out += c; i++; continue }
      if (c === '/' && likelyRegex()) { state = 'regex'; inClass = false; out += c; i++; continue }
      out += c; i++; continue
    }
    if (state === 'string') {
      out += c
      if (c === '\\') { out += (n || ''); i += 2; continue }
      if (c === quote) { state = 'code'; quote = '' }
      i++; continue
    }
    if (state === 'regex') {
      out += c
      if (c === '\\') { out += (n || ''); i += 2; continue }
      if (c === '[') { inClass = true; i++; continue }
      if (c === ']') { inClass = false; i++; continue }
      if (c === '/' && !inClass) {
        let k = i + 1
        while (k < src.length && /[a-z]/i.test(src[k])) { out += src[k]; k++ }
        state = 'code'; i = k; continue
      }
      i++; continue
    }
    if (state === 'line' && c === '\n') { state = 'code'; out += '\n'; i++; continue }
    if (state === 'block' && c === '*' && n === '/') { state = 'code'; i += 2; continue }
    i++
  }
  return out
}

let PASS = 0, FAILN = 0
const failed = []
function ok(name, cond, extra) {
  if (cond) { PASS++; return true }
  FAILN++; failed.push(name)
  console.log('  x FAIL ' + name + (extra === undefined ? '' : '  ' + JSON.stringify(extra)))
  return false
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function has(k, s) { return clean[k].indexOf(s) >= 0 }
function no(k, s) { return clean[k].indexOf(s) < 0 }

// ── 假网络：全程不碰真实外网，记录每一次请求体 ──────────────────────────
const TOKEN_OK = { access_token: 'TOKEN_XYZ', expires_in: 2592000 }
const PLANT_OK = {
  log_id: 12345,
  result: [
    { name: '雏菊', score: 0.859, baike_info: { description: '雏菊是菊科雏菊属多年生草本植物。' } },
    { name: '杭白菊', score: 0.12 }
  ]
}
const IMG_BUF = Buffer.from('JPEGDATA')
const FETCH_LOG = []
const REAL_FETCH = global.fetch

function respJson(j, status) {
  const s = status || 200
  return {
    ok: s >= 200 && s < 300, status: s,
    headers: { get: () => null },
    text: async () => JSON.stringify(j),
    json: async () => j,
    arrayBuffer: async () => Buffer.from('')
  }
}
function respImage(buf, ct, status) {
  const s = status || 200
  return {
    ok: s >= 200 && s < 300, status: s,
    headers: {
      get: (k) => {
        const key = String(k || '').toLowerCase()
        if (key === 'content-type') return ct || 'image/jpeg'
        if (key === 'content-length') return String(buf.length)
        return null
      }
    },
    text: async () => '',
    arrayBuffer: async () => buf
  }
}
function makeFetch(cfg) {
  const o = cfg || {}
  return async function (url, init) {
    const u = String(url || '')
    FETCH_LOG.push({ url: u, body: String((init && init.body) || ''), method: String((init && init.method) || 'GET') })
    if (u.indexOf('/oauth/2.0/token') >= 0) {
      if (o.tokenThrow) throw new Error(String(o.tokenThrow))
      return respJson(o.token || TOKEN_OK, o.tokenStatus || 200)
    }
    if (u.indexOf('image-classify') >= 0) {
      if (o.recogThrow) throw new Error(String(o.recogThrow))
      return respJson(o.recog || PLANT_OK, o.recogStatus || 200)
    }
    if (o.imageThrow) throw new Error(String(o.imageThrow))
    return respImage(o.imageBuf || IMG_BUF, o.imageCt || 'image/jpeg', o.imageStatus || 200)
  }
}
function useFetch(cfg) { FETCH_LOG.length = 0; global.fetch = makeFetch(cfg) }
function restoreFetch() { global.fetch = REAL_FETCH }

const SVC = require(path.join(ROOT, P.svc))
const REAL_KEYS_FOR = SVC.baiduKeysFor
function useKeys(keys) { SVC.baiduKeysFor = async () => keys }
function restoreKeys() { SVC.baiduKeysFor = REAL_KEYS_FOR }
const KEYS = { apiKey: 'BAIDU_KEY_PLAINTEXT', secretKey: 'BAIDU_SECRET_PLAINTEXT', appId: '124288592' }
const NO_KEYS = { apiKey: '', secretKey: '', appId: '124288592' }

function makeDb(store) {
  const s = store || new Map()
  const match = (q) => Object.keys(q || {}).every(function (x) { return true })
  return {
    _store: s,
    collection(n) {
      return {
        async findOne(q) {
          for (const [k, v] of s) {
            if (k.indexOf(n + '|') === 0 && Object.keys(q || {}).every(x => String(v[x]) === String(q[x]))) {
              return JSON.parse(JSON.stringify(v))
            }
          }
          return null
        },
        // 与真实 DB 契约一致：find() 同步返回 cursor，toArray() 才是异步的
        find(q) {
          const rows = []
          for (const [k, v] of s) if (k.indexOf(n + '|') === 0) rows.push(JSON.parse(JSON.stringify(v)))
          return { toArray: async () => rows }
        },
        async updateOne(q, p) {
          for (const [k, v] of s) {
            if (k.indexOf(n + '|') === 0 && Object.keys(q || {}).every(x => String(v[x]) === String(q[x]))) {
              s.set(k, Object.assign({}, v, p.$set || {})); return
            }
          }
        },
        async insertOne(r) {
          s.set(n + '|' + (r.key || r.msgId || Date.now() + Math.random()), JSON.parse(JSON.stringify(r)))
        }
      }
    }
  }
}

const VISION_PATH = path.join(ROOT, P.vision)
function compileVision(src) {
  const m = new Module(VISION_PATH, module)
  m.filename = VISION_PATH
  m.paths = Module._nodeModulePaths(path.dirname(VISION_PATH))
  m._compile(src, VISION_PATH)
  return m.exports
}

function variant(from, to, tag) {
  if (Object.keys(raw).every(k => raw[k].indexOf(from) < 0)) throw new Error('变异锚点未找到: ' + tag)
  return { from, to, tag }
}
function applyVariant(fileKey, v) {
  if (raw[fileKey].indexOf(v.from) < 0) throw new Error('变异锚点不在目标文件: ' + v.tag)
  const out = raw[fileKey].replace(v.from, v.to)
  if (out === raw[fileKey]) throw new Error('变异未生效: ' + v.tag)
  return out
}

// 判据集合：源码契约（用于变异翻红）
function judgeSource(vSrc, gSrc, sSrc) {
  const v = stripJsComments(vSrc || raw.vision)
  const g = stripJsComments(gSrc || raw.gateway)
  const s = stripJsComments(sSrc || raw.svc)
  return {
    noKeyGate: v.indexOf('if (!keys.apiKey || !keys.secretKey)') >= 0,
    errCode: v.indexOf('if (j.error_code) {') >= 0,
    base64Post: v.indexOf('image: base64, top_num:') >= 0,
    scrub: v.indexOf("out.split(v).join('***')") >= 0,
    ssrf: v.indexOf('169\\.254\\.') >= 0 && v.indexOf('if (!h ||') >= 0,
    sizeLimit: v.indexOf('if (buf.length > MAX_IMAGE_BYTES)') >= 0,
    gwImage: g.indexOf('const imageUrl = baiduVision.imageUrlFrom(d)') >= 0,
    // 2026-11-16：这条 return 补了「丢弃原因」日志，形状从单行变成块，判据只认条件本身+return
    gwPureImage: g.indexOf('if (!content && !imageUrl) {') >= 0,
    gwResolve: g.indexOf('baiduVision.resolve(db, content, localCtx)') >= 0,
    gwMarkdown: g.indexOf('(officialKeyboard || markdownReply)') >= 0,
    gwNoRender: g.indexOf("replySource.indexOf('baidu_vision') !== 0") >= 0,
    gwImagePersist: g.indexOf("imageUrl: imageUrl || ''") >= 0,
    svcUsage: s.indexOf('保存 API Key / Secret Key 即自动开启识图') >= 0 &&
      s.indexOf('桌面端当前没有「拍照识花 / 图片识别」入口') < 0,
    svcKeysFor: s.indexOf('async function baiduKeysFor(db, ctx)') >= 0
  }
}

async function main() {
  const V = require(VISION_PATH)
  const GW = require(path.join(ROOT, P.gateway))
  const qq = require(path.join(ROOT, 'server/src/qqClient'))
  const { COMMAND_DEFS } = require(path.join(ROOT, P.defs))

  section('A. 源码契约（图片入口 / 真链路 / 模板不改）')
  ok('A0 5 份源码都读到、剔注释保留率 ≥55% 且状态机自证生效',
    Object.keys(P).length === 5 &&
    Object.keys(P).every(k => clean[k].length >= raw[k].length * 0.55) &&
    stripJsComments('let a = 1 // x\nlet b = 2 /* y */\n').indexOf('x') < 0 &&
    stripJsComments('const r = /a[\\]"b/ // z\nlet c = 3\n').indexOf('let c = 3') >= 0)
  const J = judgeSource()
  ok('A1 源码契约 14 项全绿', Object.keys(J).every(k => J[k] === true), J)
  ok('A2 百度 Key 唯一读取口是 serviceKeys.baiduKeysFor，模块不自己绕开归属',
    has('vision', 'serviceKeys.baiduKeysFor(db, ctx || {})') && no('vision', 'process.env.BAIDU'))
  ok('A3 百度三个上游端点与云端 qq-bot-webhook 同口径',
    has('vision', '/rest/2.0/image-classify/v1/plant') &&
    has('vision', '/rest/2.0/image-classify/v1/animal') &&
    has('vision', '/rest/2.0/image-classify/v2/dish') &&
    has('vision', "/oauth/2.0/token"))
  ok('A4 结果卡片逐字对齐云端 _autoRecognizeImage / _communityRecognizeCmd',
    has('vision', "'🌿 **植物识别结果**") &&
    has('vision', "'🔄 认错了？发「植物识别」+换张清晰叶子/花的照片'") &&
    has('vision', "💡 类型更准可发「植物识别 / 动物识别 / 菜品识别」+图片"))
  ok('A5 ①a 排在 ③ 静态 command_defs 之前，用户自定义模板 ① 仍优先',
    clean.gateway.indexOf('baiduVision.resolve(db, content, localCtx)') <
    clean.gateway.indexOf('replyCatalog.matchCommand(content)') &&
    clean.gateway.indexOf('replyCatalog.lookupTemplate') <
    clean.gateway.indexOf('baiduVision.resolve(db, content, localCtx)'))
  ok('A6 纯图片消息不再被 if (!content) return 吞掉',
    no('gateway', 'if (!content) return') && has('gateway', 'const isPureImage = !content.trim() && !!imageUrl'))
  ok('A7 百度卡说明不再声称「桌面端没有图片识别入口」',
    no('svc', '桌面端当前没有「拍照识花 / 图片识别」入口') &&
    has('svc', '保存 API Key / Secret Key 即自动开启识图'))
  ok('A8 /ai 的百度自检不假装发了请求，如实指引用发图验证',
    has('apiKeys', '百度识图请用发图验证（本页不单独自检，未发起外部请求）') &&
    has('apiKeys', 'checked: false'))
  const scanDef = COMMAND_DEFS.find(d => d.n === '识花') || null
  ok('A9 commandDefs 的「识花」模板 / 键盘 / 别名一字未改（新链路只在本机交互层接管）',
    !!scanDef &&
    scanDef.a.join(',') === 'identify,识图,拍照识花,这是什么花,看图识物,植物识别,动物识别,菜品识别' &&
    scanDef.r.indexOf('请发送花的照片') >= 0 &&
    scanDef.m === 'plant_care' && scanDef.k.content.rows.length === 3)
  ok('A10 图片下载走本机二进制，不把 QQ 临时链丢给百度抓取',
    has('vision', 'buf.toString(\'base64\')') && no('vision', 'url: imageUrl, top_num'))

  section('B. 指令 / 图片地址解析真跑')
  const b1 = V.parse('', true)
  ok('B1 纯图片 → 自动植物识别意图', !!b1 && b1.kind === 'auto' && b1.category === 'plant')
  ok('B2 「识图 / 植物识别 / 花草识别 / 拍照识花 / 百度识图」全命中 plant',
    ['识图', '植物识别', '花草识别', '拍照识花', '百度识图'].every(w => {
      const q = V.parse(w, false); return q && q.kind === 'command' && q.category === 'plant'
    }))
  const b3 = V.parse('动物识别', false)
  const b4 = V.parse('菜品识别', false)
  ok('B3 动物 / 菜品识别映射到对应端点类别',
    b3.category === 'animal' && b4.category === 'dish')
  const b5 = V.parse('/识图 https://cdn.example.com/a.jpg', false)
  ok('B4 命令可带图片 URL，且斜杠前缀被清洗', !!b5 && b5.url === 'https://cdn.example.com/a.jpg')
  const b6 = V.parse('<@!123456> 植物识别', false)
  ok('B5 群 @ 前缀不影响识别命令', !!b6 && b6.category === 'plant')
  ok('B6 普通命令不会被识别链抢走', V.parse('帮助', false) === null && V.parse('菜单', false) === null)
  ok('B7 attachments / msg_elements / 顶层 image_url 三种图片结构都能取到 URL',
    V.imageUrlFrom({ attachments: [{ content_type: 'image/png', url: 'https://a.cn/1.png' }] }) === 'https://a.cn/1.png' &&
    V.imageUrlFrom({ msg_elements: [{ type: 'image', url: '//a.cn/2.png' }] }) === 'https://a.cn/2.png' &&
    V.imageUrlFrom({ image_url: 'https://a.cn/3.png' }) === 'https://a.cn/3.png')
  ok('B8 非图片附件 / 非 http(s) 地址一律不取',
    V.imageUrlFrom({ attachments: [{ content_type: 'video/mp4', url: 'https://a.cn/v.mp4' }] }) === '' &&
    V.normalizeImageUrl('javascript:alert(1)') === '')
  ok('B9 内网 / 本机地址被 SSRF 检查拒绝',
    V.safeImageUrl('http://127.0.0.1/x') === null &&
    V.safeImageUrl('http://192.168.1.1/x') === null &&
    V.safeImageUrl('http://localhost/x') === null &&
    !!V.safeImageUrl('https://gchat.qpic.cn/a.jpg'))
  ok('B10 相似度换算与云端一致（0.859 → 85.9%）',
    V.scoreOf({ score: 0.859 }) === '（相似度 85.9%）' && V.scoreOf({}) === '')

  section('C. 真跑 resolve：真结果 / 四态失败 / 不泄密')
  const CTX = { botAppId: 'GUARD_BOT', openid: 'GUARD_U', imageUrl: 'https://gchat.qpic.cn/flower.jpg', isPureImage: true }
  async function runResolve(cfg, keys, ctx) {
    const db = makeDb(new Map())
    V.TOKEN_CACHE.clear(); V.RECENT_IMAGE.clear()
    useFetch(cfg); useKeys(keys || KEYS)
    try { return await V.resolve(db, '', ctx || CTX) }
    finally { restoreFetch(); restoreKeys() }
  }
  const c1 = await runResolve({})
  ok('C1 纯图片真跑 ⇒ 百度真结果卡片（雏菊 85.9% + 养护引导）',
    !!c1 && c1.source === 'baidu_vision:auto' && c1.markdown === true &&
    c1.content.indexOf('雏菊') >= 0 && c1.content.indexOf('85.9%') >= 0 &&
    c1.content.indexOf('养护 雏菊') >= 0 && c1.content.indexOf('菊科雏菊属') >= 0)
  const lastPost = FETCH_LOG.filter(r => r.url.indexOf('image-classify') >= 0).slice(-1)[0] || {}
  ok('C2 请求体是 image=<base64>，不是 QQ 临时链 url=',
    lastPost.body.indexOf('image=') >= 0 &&
    lastPost.body.indexOf(encodeURIComponent(IMG_BUF.toString('base64'))) >= 0 &&
    lastPost.body.indexOf('url=https%3A%2F%2Fgchat') < 0)
  ok('C3 token 按 Key 缓存，一次识别只换一次 token',
    FETCH_LOG.filter(r => r.url.indexOf('/oauth/2.0/token') >= 0).length === 1 &&
    FETCH_LOG.filter(r => r.url.indexOf('image-classify') >= 0).length === 1)
  ok('C4 成功文案不含明文 Key / Secret / token',
    c1.content.indexOf(KEYS.apiKey) < 0 && c1.content.indexOf(KEYS.secretKey) < 0 &&
    c1.content.indexOf('TOKEN_XYZ') < 0)
  const c5 = await runResolve({}, NO_KEYS)
  ok('C5 没配百度 Key ⇒ 如实提示未配置，零外部请求，绝不假识别',
    !!c5 && c5.source === 'baidu_vision:no_key' && c5.content.indexOf('看图识物未配置') >= 0 &&
    FETCH_LOG.length === 0 && c5.content.indexOf('雏菊') < 0)
  const c6 = await runResolve({}, KEYS, { botAppId: 'GUARD_BOT', openid: 'GUARD_U', imageUrl: '', isPureImage: false })
  // 无图 + 纯图片意图不成立：这里直接验命令模式的无图提示
  const c6b = await (async function () {
    const db = makeDb(new Map())
    useFetch({}); useKeys(KEYS)
    try { return await V.resolve(db, '识图', { botAppId: 'GUARD_BOT', openid: 'U_NOPIC' }) }
    finally { restoreFetch(); restoreKeys() }
  })()
  ok('C6 无图片 ⇒ 如实给用法，不发任何百度请求',
    !!c6b && c6b.source === 'baidu_vision:no_image' &&
    c6b.content.indexOf('没找到可识别的图片') >= 0 &&
    FETCH_LOG.length === 0 && !c6)
  const c7 = await runResolve({ imageStatus: 404 })
  ok('C7 图片下载 HTTP 404 ⇒ 逐字回原因，不编造花名',
    !!c7 && c7.source === 'baidu_vision:image_fail' &&
    c7.content.indexOf('图片下载失败（HTTP 404）') >= 0 && c7.content.indexOf('雏菊') < 0)
  const c8 = await runResolve({ token: { error: 'invalid_client', error_description: 'unknown client id' } })
  ok('C8 百度鉴权失败 ⇒ 逐字回原因，且不泄露 Key',
    !!c8 && c8.source === 'baidu_vision:api_fail' &&
    c8.content.indexOf('百度鉴权未返回 access_token') >= 0 &&
    c8.content.indexOf(KEYS.apiKey) < 0 && c8.content.indexOf('雏菊') < 0)
  const c9 = await runResolve({ recog: { error_code: 216201, error_msg: 'image format error' } })
  ok('C9 百度 HTTP 200 + error_code 也算失败（不许假绿）',
    !!c9 && c9.source === 'baidu_vision:api_fail' &&
    c9.content.indexOf('216201') >= 0 && c9.content.indexOf('image format error') >= 0 &&
    c9.content.indexOf('雏菊') < 0)
  const c10 = await runResolve({ recog: { log_id: 1, result: [] } })
  ok('C10 百度 0 结果 ⇒ 如实说明未取得结果',
    !!c10 && c10.source === 'baidu_vision:api_fail' &&
    c10.content.indexOf('百度未返回识别结果') >= 0 && c10.content.indexOf('雏菊') < 0)
  const c11 = await runResolve({ tokenThrow: 'network down BAIDU_KEY_PLAINTEXT BAIDU_SECRET_PLAINTEXT' })
  ok('C11 网络异常里的明文凭据被 scrub 过滤',
    !!c11 && c11.source === 'baidu_vision:api_fail' &&
    c11.content.indexOf(KEYS.apiKey) < 0 && c11.content.indexOf(KEYS.secretKey) < 0)
  const c12 = await runResolve({ recog: { error_code: 110, error_msg: 'Access token invalid' } })
  ok('C12 token 失效错误码触发一次强制刷新重试',
    FETCH_LOG.filter(r => r.url.indexOf('/oauth/2.0/token') >= 0).length === 2 &&
    FETCH_LOG.filter(r => r.url.indexOf('image-classify') >= 0).length === 2 &&
    !!c12 && c12.content.indexOf('110') >= 0)
  const c13 = await (async function () {
    const db = makeDb(new Map())
    await db.collection('c2c_messages').insertOne({
      botAppId: 'GUARD_BOT', openid: 'U_HIST', direction: 'in',
      imageUrl: 'https://gchat.qpic.cn/old.jpg', createdAt: new Date()
    })
    useFetch({}); useKeys(KEYS)
    try { return await V.resolve(db, '植物识别', { botAppId: 'GUARD_BOT', openid: 'U_HIST' }) }
    finally { restoreFetch(); restoreKeys() }
  })()
  ok('C13 「植物识别」无参反查本机最近图片，命令模式出多候选列表',
    !!c13 && c13.source === 'baidu_vision:command' &&
    c13.content.indexOf('识别结果') >= 0 && c13.content.indexOf('1. **雏菊**') >= 0 &&
    c13.content.indexOf('2. **杭白菊**') >= 0,
    { source: c13 && c13.source, content: String((c13 && c13.content) || '').slice(0, 220) })
  const c14 = await (async function () {
    useFetch({}); useKeys(KEYS)
    try { return await V.resolve(makeDb(new Map()), '识图 http://127.0.0.1/private.jpg',
      { botAppId: 'GUARD_BOT', openid: 'U_SSRF' }) }
    finally { restoreFetch(); restoreKeys() }
  })()
  ok('C14 用户给的内网图片地址被拒，零图片下载请求',
    !!c14 && c14.source === 'baidu_vision:image_fail' &&
    FETCH_LOG.filter(r => r.method === 'GET').length === 0)
  const c15 = await (async function () {
    const db = makeDb(new Map())
    await db.collection('c2c_messages').insertOne({
      botAppId: 'GUARD_BOT', openid: 'U_IN_GROUP', direction: 'in',
      imageUrl: 'https://gchat.qpic.cn/c2c-only.jpg', createdAt: new Date()
    })
    await db.collection('group_messages').insertOne({
      botAppId: 'GUARD_BOT', groupOpenid: 'G_HIST', openid: 'U_IN_GROUP', direction: 'in',
      imageUrl: 'https://gchat.qpic.cn/group.jpg', createdAt: new Date()
    })
    V.RECENT_IMAGE.clear()
    useFetch({}); useKeys(KEYS)
    try { return await V.resolve(db, '识图', { botAppId: 'GUARD_BOT', groupOpenid: 'G_HIST', openid: 'U_IN_GROUP' }) }
    finally { restoreFetch(); restoreKeys() }
  })()
  ok('C15 群聊「识图」只反查 group_messages，不拿单聊图片串场',
    !!c15 && c15.source === 'baidu_vision:command' && c15.content.indexOf('雏菊') >= 0 &&
    FETCH_LOG.some(r => r.method === 'GET' && r.url.indexOf('group.jpg') >= 0) &&
    FETCH_LOG.every(r => r.url.indexOf('c2c-only.jpg') < 0))

  section('D. 真跑 handleIncoming：QQ 实际收到什么')
  async function runGateway(d, keys, cfg, keepRecent) {
    const origText = qq.sendC2cMessage, origGroup = qq.sendGroupMessage, origRich = qq.sendRichMessage
    let sent = null
    qq.sendC2cMessage = async (target, content, msgType) => {
      sent = { kind: 'text', target, content, msgType }; return { ok: true, messageId: 'MID1' }
    }
    qq.sendGroupMessage = async (target, content) => {
      sent = { kind: 'text', target, content }; return { ok: true, messageId: 'MID1' }
    }
    qq.sendRichMessage = async (o) => {
      sent = { kind: 'rich', payload: o }; return { ok: true, messageId: 'MID1' }
    }
    useKeys(keys || KEYS); useFetch(cfg || {})
    if (!keepRecent) { V.TOKEN_CACHE.clear(); V.RECENT_IMAGE.clear() }
    const store = new Map()
    const db = makeDb(store)
    try {
      await GW.handleIncoming(db, { appId: 'GW_BOT', secret: 'x' }, 'C2C_MESSAGE_CREATE', d, 'EV_' + String(d.id))
    } finally {
      qq.sendC2cMessage = origText; qq.sendGroupMessage = origGroup; qq.sendRichMessage = origRich
      restoreFetch(); restoreKeys()
    }
    return { sent, store }
  }
  const sentText = (r) => String((r.sent && (r.sent.content || (r.sent.payload && r.sent.payload.content))) || '')
  const IMG_EVENT = {
    id: 'M_IMG1', content: '',
    author: { user_openid: 'U_GW' },
    attachments: [{ content_type: 'image/jpeg', url: 'https://gchat.qpic.cn/daisy.jpg' }]
  }
  const g1 = await runGateway(IMG_EVENT, KEYS, {})
  ok('D1 纯图片（content 为空）⇒ QQ 实收百度真结果，而不是被静默丢弃',
    !!g1.sent && sentText(g1).indexOf('雏菊') >= 0 &&
    sentText(g1).indexOf('85.9%') >= 0 && sentText(g1).indexOf('养护 雏菊') >= 0)
  ok('D2 识别结果走 msg_type=2 Markdown 富消息（不是裸 ** 文本）',
    g1.sent.kind === 'rich' && g1.sent.payload.msgType === 'markdown' &&
    g1.sent.payload.isC2C === true && g1.sent.payload.target === 'U_GW')
  ok('D3 入站消息落库带 imageUrl，供「识图」反查',
    [...g1.store.values()].some(r => r.direction === 'in' && r.imageUrl === 'https://gchat.qpic.cn/daisy.jpg'))
  const g2 = await runGateway({
    id: 'M_IMG2', content: '植物识别',
    author: { user_openid: 'U_GW' },
    attachments: [{ content_type: 'image/jpeg', url: 'https://gchat.qpic.cn/rose.jpg' }]
  }, KEYS, {})
  ok('D4 「植物识别」+同条图片 ⇒ 用本次图片真识别（不再回小程序死链引导）',
    sentText(g2).indexOf('识别结果') >= 0 && sentText(g2).indexOf('雏菊') >= 0 &&
    sentText(g2).indexOf('小程序里上传') < 0)
  const g3 = await runGateway(IMG_EVENT, NO_KEYS, {})
  ok('D5 没配 Key 的纯图片 ⇒ QQ 如实回「未配置」，不是空回复 / 不是菜单',
    sentText(g3).indexOf('看图识物未配置') >= 0 && FETCH_LOG.length === 0 &&
    sentText(g3).indexOf('雏菊') < 0)
  const g4 = await runGateway(IMG_EVENT, KEYS, { recog: { error_code: 17, error_msg: 'Open api daily request limit reached' } })
  ok('D6 百度配额耗尽 ⇒ QQ 实收逐字错误码，绝不假成功',
    sentText(g4).indexOf('17') >= 0 && sentText(g4).indexOf('daily request limit') >= 0 &&
    sentText(g4).indexOf('雏菊') < 0)
  const g5 = await runGateway({ id: 'M_TXT', content: '帮助', author: { user_openid: 'U_GW' } }, KEYS, {})
  ok('D7 普通文本命令不被识图抢走，零百度请求',
    !!g5.sent && sentText(g5).length > 0 && sentText(g5).indexOf('识别结果') < 0 &&
    FETCH_LOG.filter(r => r.url.indexOf('baidubce.com') >= 0).length === 0)

  section('E. 变异测试（每组必须翻红，防假绿）')
  const before = judgeSource()
  const VARIANTS = [
    ['E1', 'gateway', variant('const imageUrl = baiduVision.imageUrlFrom(d)', "const imageUrl = ''", '撤掉图片解析'), 'gwImage', null],
    ['E2', 'gateway', variant('if (!content && !imageUrl) {', 'if (!content) {', '纯图片重新被丢弃'), 'gwPureImage', null],
    ['E3', 'gateway', variant('await baiduVision.resolve(db, content, localCtx)', 'null', '撤掉 ①a 接入'), 'gwResolve', null],
    ['E4', 'gateway', variant('(officialKeyboard || markdownReply)', '(officialKeyboard)', '撤掉 Markdown 下发'), 'gwMarkdown', null],
    ['E5', 'gateway', variant("replySource.indexOf('baidu_vision') !== 0", 'true', '识别结果被模板渲染污染'), 'gwNoRender', null],
    ['E6', 'gateway', variant("imageUrl: imageUrl || ''", "imageUrl: ''", '撤掉图片落库/反查'), 'gwImagePersist', null],
    ['E7', 'vision', variant('if (!keys.apiKey || !keys.secretKey)', 'if (false)', '撤掉未配 Key 闸门'), 'noKeyGate', 'noKey'],
    ['E8', 'vision', variant('if (j.error_code) {', 'if (false) {', '撤掉 error_code 检查'), 'errCode', 'apiFail'],
    ['E9', 'vision', variant('image: base64, top_num:', 'url: base64, top_num:', '改回 URL 参数 / 不直传图片'), 'base64Post', 'bodyHasImage'],
    ['E10', 'vision', variant("out.split(v).join('***')", 'out', '撤掉明文过滤'), 'scrub', 'noLeak'],
    ['E11', 'vision', variant('if (buf.length > MAX_IMAGE_BYTES)', 'if (false)', '撤掉 4MB 限制'), 'sizeLimit', null],
    ['E12', 'svc', variant('保存 API Key / Secret Key 即自动开启识图', '桌面端当前没有「拍照识花 / 图片识别」入口', '说明退回「没有入口」'), 'svcUsage', null]
  ]
  // 真跑判据：撤掉 Key 闸门 / error_code / base64 / scrub 时，行为也必须翻红
  async function runtimeJudge(V2, which) {
    V2.TOKEN_CACHE.clear(); V2.RECENT_IMAGE.clear()
    const db = makeDb(new Map())
    const ctx = { botAppId: 'GUARD_BOT', openid: 'U_VAR', imageUrl: 'https://gchat.qpic.cn/x.jpg', isPureImage: true }
    if (which === 'noKey') {
      useFetch({}); useKeys(NO_KEYS)
      try {
        const r = await V2.resolve(db, '', ctx)
        return !!r && r.source === 'baidu_vision:no_key' && FETCH_LOG.length === 0
      } finally { restoreFetch(); restoreKeys() }
    }
    if (which === 'apiFail') {
      useFetch({ recog: { error_code: 216201, error_msg: 'image format error' } }); useKeys(KEYS)
      try {
        const r = await V2.resolve(db, '', ctx)
        return !!r && r.source === 'baidu_vision:api_fail' && r.content.indexOf('216201') >= 0
      } finally { restoreFetch(); restoreKeys() }
    }
    if (which === 'bodyHasImage') {
      useFetch({}); useKeys(KEYS)
      try {
        await V2.resolve(db, '', ctx)
        const post = FETCH_LOG.filter(r => r.url.indexOf('image-classify') >= 0).slice(-1)[0] || {}
        return post.body.indexOf('image=') >= 0 &&
          post.body.indexOf(encodeURIComponent(IMG_BUF.toString('base64'))) >= 0
      } finally { restoreFetch(); restoreKeys() }
    }
    if (which === 'noLeak') {
      useFetch({ tokenThrow: 'BAIDU_KEY_PLAINTEXT BAIDU_SECRET_PLAINTEXT' }); useKeys(KEYS)
      try {
        const r = await V2.resolve(db, '', ctx)
        return !!r && r.content.indexOf(KEYS.apiKey) < 0 && r.content.indexOf(KEYS.secretKey) < 0
      } finally { restoreFetch(); restoreKeys() }
    }
    return false
  }
  for (const [tag, fileKey, v, judgeKey, runtimeKey] of VARIANTS) {
    const mutated = applyVariant(fileKey, v)
    const vSrc = fileKey === 'vision' ? mutated : raw.vision
    const gSrc = fileKey === 'gateway' ? mutated : raw.gateway
    const sSrc = fileKey === 'svc' ? mutated : raw.svc
    const after = judgeSource(vSrc, gSrc, sSrc)
    const red = before[judgeKey] === true && after[judgeKey] === false
    let runtimeRed = true
    if (runtimeKey) {
      const V2 = compileVision(vSrc)
      runtimeRed = !(await runtimeJudge(V2, runtimeKey))
    }
    ok(tag + ' 变异「' + v.tag + '」源码契约 + 真跑判据翻红', red && runtimeRed,
      { judgeKey: judgeKey, sourceRed: red, runtimeKey: runtimeKey, runtimeRed: runtimeRed })
  }

  section('结果')
  console.log('PASS=' + PASS + '  FAIL=' + FAILN)
  if (FAILN) { console.log('失败项：' + failed.join(' | ')); process.exitCode = 1 }
}

main().catch(function (e) {
  console.error('守卫异常：' + (e && e.stack || e))
  restoreFetch(); restoreKeys()
  process.exitCode = 1
})
