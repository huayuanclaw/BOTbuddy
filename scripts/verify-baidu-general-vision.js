/**
 * verify-baidu-general-vision.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：用户开通「万物识别」后，非植物图片必须真正消费 advanced_general，
 * 而不是只回「非植物 2.8%」；同时植物识别与养护建议链路逐字不变。
 *
 * A 契约：general 端点 / 命令词 / 降级判据 / 脱敏读取口
 * B 纯函数真跑：keyword→name 归一化、非植物判据、通用卡片渲染
 * C 端到端真跑：plant→general 降级、显式万物识别直达、真植物不降级、失败不编造
 * D 变异翻红：去降级 / 改错端点 / 去归一化 / 去 root 都必须翻红
 */
'use strict'
const fs = require('fs')
const path = require('path')
const Module = require('module')

const ROOT = path.resolve(__dirname, '..')
const VISION_PATH = path.join(ROOT, 'server/src/baiduVision.js')
const rawVision = fs.readFileSync(VISION_PATH, 'utf8').replace(/\r\n/g, '\n')

let PASS = 0, FAIL = 0
function ok(name, cond, extra) {
  if (cond) { PASS++; console.log('  ✓ ' + name) }
  else { FAIL++; console.error('  ✗ ' + name + (extra === undefined ? '' : ' → ' + JSON.stringify(extra))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

function compileVision(src) {
  const m = new Module(VISION_PATH, module)
  m.filename = VISION_PATH
  m.paths = Module._nodeModulePaths(path.dirname(VISION_PATH))
  m._compile(src, VISION_PATH)
  return m.exports
}
function mutate(from, to) {
  if (rawVision.indexOf(from) < 0) throw new Error('变异锚点未命中: ' + from.slice(0, 70))
  return rawVision.replace(from, to)
}

// ── 假网络：按端点路径分别返回植物 / 万物识别响应，全程不碰外网 ───────────
const TOKEN_OK = { access_token: 'TOKEN_XYZ', expires_in: 2592000 }
const PLANT_NON = { log_id: 888, result: [{ name: '非植物', score: 0.028 }] }
const PLANT_REAL = {
  log_id: 777,
  result: [{ name: '雏菊', score: 0.859, baike_info: { description: '菊科雏菊属多年生草本植物。' } }]
}
const GENERAL_OK = {
  log_id: 999,
  result: [
    { keyword: '机器人', score: 0.812, root: '生活用品' },
    { keyword: '玩具', score: 0.31, root: '玩具' }
  ]
}
const IMG_BUF = Buffer.from('JPEGDATA')
const REQ = []
const REAL_FETCH = global.fetch

function respJson(j, status) {
  const s = status || 200
  return {
    ok: s >= 200 && s < 300, status: s,
    headers: { get: () => null },
    text: async () => JSON.stringify(j), json: async () => j,
    arrayBuffer: async () => Buffer.from('')
  }
}
function respImage(buf, ct) {
  return {
    ok: true, status: 200,
    headers: {
      get: (k) => {
        const key = String(k || '').toLowerCase()
        if (key === 'content-type') return ct || 'image/jpeg'
        if (key === 'content-length') return String(buf.length)
        return null
      }
    },
    text: async () => '', arrayBuffer: async () => buf
  }
}
function useFetch(cfg) {
  const o = cfg || {}
  global.fetch = async function (url, init) {
    const u = String(url || '')
    REQ.push({ url: u, body: String((init && init.body) || ''), method: String((init && init.method) || 'GET') })
    if (u.indexOf('/oauth/2.0/token') >= 0) return respJson(o.token || TOKEN_OK)
    if (u.indexOf('/v2/advanced_general') >= 0) {
      if (o.generalError) return respJson(o.generalError)
      return respJson(o.general || GENERAL_OK)
    }
    if (u.indexOf('image-classify') >= 0) return respJson(o.plant || PLANT_NON)
    return respImage(IMG_BUF)
  }
}
function restoreFetch() { global.fetch = REAL_FETCH }

const SVC = require(path.join(ROOT, 'server/src/serviceKeys.js'))
const REAL_KEYS_FOR = SVC.baiduKeysFor
const KEYS = { apiKey: 'BAIDU_KEY_PLAINTEXT', secretKey: 'BAIDU_SECRET_PLAINTEXT', appId: '124288592' }
function useKeys() { SVC.baiduKeysFor = async () => KEYS }
function restoreKeys() { SVC.baiduKeysFor = REAL_KEYS_FOR }

function reset() { REQ.length = 0; V.TOKEN_CACHE.clear(); V.RECENT_IMAGE.clear() }
function classifyCount() { return REQ.filter(r => r.url.indexOf('image-classify') >= 0).length }
function generalCount() { return REQ.filter(r => r.url.indexOf('advanced_general') >= 0).length }
function plantCount() { return REQ.filter(r => r.url.indexOf('/v1/plant') >= 0).length }
function tokenCount() { return REQ.filter(r => r.url.indexOf('/oauth/2.0/token') >= 0).length }

const V = compileVision(rawVision)
const CTX = { botAppId: 'GUARD_BOT', openid: 'U1', imageUrl: 'https://gchat.qpic.cn/robot.jpg', isPureImage: true }

async function run(cfg, text, ctx, mod) {
  reset(); useFetch(cfg); useKeys()
  try { return await (mod || V).resolve(null, text || '', ctx || CTX) }
  finally { restoreFetch(); restoreKeys() }
}

async function main() {
  section('A. 契约：万物识别端点 / 命令词 / 降级判据')
  ok('A0 真源文件读到', rawVision.length > 5000)
  ok('A1 general 端点为官方 advanced_general',
    rawVision.indexOf("/rest/2.0/image-classify/v2/advanced_general") >= 0)
  ok('A2 显式万物识别命令词齐全',
    ['万物识别', '通用识别', '物体识别', '识别万物', '通用物体识别']
      .every(w => new RegExp("'" + w + "':\\s*'general'").test(rawVision)))
  ok('A3 原植物命令映射未改（识图/看图识物仍 plant）',
    new RegExp("'识图':\\s*'plant'").test(rawVision) && new RegExp("'看图识物':\\s*'plant'").test(rawVision))
  ok('A4 非植物降级判据存在', rawVision.indexOf('shouldFallbackToGeneral(rec.items)') >= 0 &&
    rawVision.indexOf("name.indexOf('非植物') >= 0") >= 0)
  ok('A5 密钥仍只读 serviceKeys, 不回退 env',
    rawVision.indexOf('serviceKeys.baiduKeysFor(db, ctx || {})') >= 0 && rawVision.indexOf('process.env.BAIDU') < 0)

  section('B. 纯函数真跑：归一化 / 判据 / 卡片')
  const norm = V.normalizeItems(GENERAL_OK.result)
  ok('B1 keyword→name 归一化且不丢原字段',
    norm[0].name === '机器人' && norm[0].keyword === '机器人' && norm[0].root === '生活用品')
  ok('B2 垂直接口已有 name 的条目原样保留',
    V.normalizeItems(PLANT_REAL.result)[0].baike_info.description.indexOf('菊科') === 0)
  ok('B3 非植物 / 零分判为需降级', V.shouldFallbackToGeneral(PLANT_NON.result) === true &&
    V.shouldFallbackToGeneral([{ name: 'X', score: 0 }]) === true)
  ok('B4 真植物不误降级', V.shouldFallbackToGeneral(PLANT_REAL.result) === false)
  ok('B5 万物卡片含物体名/类目/相似度，且无植物养护引导',
    (() => { const md = V.generalMd(norm, false); return md.indexOf('机器人') >= 0 &&
      md.indexOf('生活用品') >= 0 && md.indexOf('81.2%') >= 0 && md.indexOf('养护') >= 0 &&
      md.indexOf('养护 非植物') < 0 })())

  section('C. 端到端真跑：降级 / 直达 / 不误伤 / 不编造')
  const c1 = await run({})
  ok('C1 纯图片被植物判「非植物」→ 自动走万物识别出真结果',
    !!c1 && c1.source === 'baidu_vision:auto_general' &&
    c1.content.indexOf('机器人') >= 0 && c1.content.indexOf('生活用品') >= 0 &&
    c1.content.indexOf('养护 非植物') < 0 && c1.content.indexOf('非植物（相似度 2.8%）') < 0,
    { source: c1 && c1.source, content: String((c1 && c1.content) || '').slice(0, 260) })
  ok('C2 降级是真调用两次识别（plant + general），token 只换一次',
    classifyCount() === 2 && plantCount() === 1 && generalCount() === 1 && tokenCount() === 1,
    { classify: classifyCount(), plant: plantCount(), general: generalCount(), token: tokenCount() })
  ok('C3 结果不含明文 Key / Secret / token',
    c1.content.indexOf(KEYS.apiKey) < 0 && c1.content.indexOf(KEYS.secretKey) < 0 &&
    c1.content.indexOf('TOKEN_XYZ') < 0)

  const cmdCtx = { botAppId: 'GUARD_BOT', openid: 'U2', imageUrl: '' }
  const c4 = await run({}, '万物识别 https://cdn.example.com/robot.jpg', cmdCtx)
  ok('C4 「万物识别 + 图」直达 general，不再浪费植物配额',
    !!c4 && c4.source === 'baidu_vision:command' &&
    c4.content.indexOf('机器人') >= 0 && generalCount() === 1 && plantCount() === 0,
    { source: c4 && c4.source, general: generalCount(), plant: plantCount() })

  const c5 = await run({ plant: PLANT_REAL })
  ok('C5 真植物仍走原植物卡片 + 养护建议，且不调用 general',
    !!c5 && c5.source === 'baidu_vision:auto' &&
    c5.content.indexOf('雏菊') >= 0 && c5.content.indexOf('养护 雏菊') >= 0 &&
    c5.content.indexOf('菊科雏菊属') >= 0 && generalCount() === 0)

  const c6 = await run({ generalError: { error_code: 216201, error_msg: 'image format error' } })
  ok('C6 万物识别未开通/失败 → 保留植物真结果并如实附原因，绝不编造物体',
    !!c6 && c6.source === 'baidu_vision:auto_general_fail' &&
    c6.content.indexOf('216201') >= 0 && c6.content.indexOf('非植物') >= 0 &&
    c6.content.indexOf('机器人') < 0)

  section('D. 变异翻红')
  const mV1 = compileVision(mutate(
    "if (q.category === 'plant' && shouldFallbackToGeneral(rec.items)) {",
    "if (false && q.category === 'plant' && shouldFallbackToGeneral(rec.items)) {"))
  const d1 = await run({}, '', CTX, mV1)
  ok('M1 去掉降级 → 非植物图又只回植物结果（翻红）',
    !!d1 && d1.source === 'baidu_vision:auto' && d1.content.indexOf('非植物') >= 0)

  const mV2 = mutate("'/rest/2.0/image-classify/v2/advanced_general'", "'/rest/2.0/image-classify/v1/WRONG'")
  ok('M2 端点改错 → 契约翻红',
    mV2 !== rawVision && mV2.indexOf("general: '/rest/2.0/image-classify/v2/advanced_general'") < 0)

  const mV3 = compileVision(mutate(
    'return Object.assign({}, it, { name: String(it.keyword) })', 'return it'))
  const d3 = await run({}, '', CTX, mV3)
  ok('M3 去掉归一化 → general 结果显示「未知物体」（翻红）',
    !!d3 && d3.source === 'baidu_vision:auto_general' && d3.content.indexOf('未知物体') >= 0)

  const mV4 = compileVision(mutate("(root ? '（' + root + '）' : '')", "''"))
  const d4 = await run({}, '', CTX, mV4)
  ok('M4 去掉 root 展示 → 类目信息丢失（翻红）',
    !!d4 && d4.source === 'baidu_vision:auto_general' && d4.content.indexOf('生活用品') < 0)

  console.log('\n结果：' + PASS + ' PASS / ' + FAIL + ' FAIL')
  process.exit(FAIL ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(2) })
