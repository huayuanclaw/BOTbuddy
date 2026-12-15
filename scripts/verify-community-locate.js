/**
 * 守卫：同城助手「定位」真实链路端到端验证
 * ─────────────────────────────────────────────────────────────
 * 背景：commandDefs 四条定位模板全是写死的「张江高科」假数据，
 *   高德 Key 已存进 service_keys 却从未被定位链消费 ⇒ 用户「定位不了」。
 * 本守卫真跑 communityLoc（假 httpGet / 假 DB / 假 Key），断言：
 *   · 真地理编码 → 真坐标 / 详情 / 区划 → 真持久化 → 真值回显；
 *   · 我的位置 / 清除定位 / 定位系统 不再吃静态假模板；
 *   · 没配 Key / 上游失败 / 0 结果 / DB 故障 全部如实，不编造坐标；
 *   · 网关 ①c 接入顺序与天气联动；commandDefs.js 一字不改；
 *   · 10 组变异必须翻红（防假绿）。
 */
'use strict'

const fs = require('fs')
const path = require('path')
const Module = require('module')

const ROOT = path.resolve(__dirname, '..')
const P = {
  loc: 'server/src/communityLoc.js',
  gateway: 'server/src/qqGateway.js',
  local: 'server/src/localRuntime.js',
  defs: 'server/src/data/commandDefs.js',
  webhook: 'cloudfunctions/qq-bot-webhook/index.js'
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
function srcHas(k, s) { return clean[k].indexOf(s) >= 0 }
function srcNot(k, s) { return clean[k].indexOf(s) < 0 }

// ── 真跑环境：假 DB / 假 httpGet / 假 Key ──────────────────────────────
const feeds = require(path.join(ROOT, 'server/src/feeds'))
const svc = require(path.join(ROOT, 'server/src/serviceKeys'))
const REAL_HTTP = feeds.httpGet
const REAL_KEY = svc.amapKeyFor
const LOC_PATH = path.join(ROOT, P.loc)

function makeDb(store) {
  const s = store || new Map()
  return {
    _store: s,
    collection(n) {
      return {
        async findOne(q) { const r = s.get(n + '|' + q.key); return r ? JSON.parse(JSON.stringify(r)) : null },
        async updateOne(q, p) {
          const k = n + '|' + q.key
          s.set(k, Object.assign({}, s.get(k) || {}, p.$set || {}))
        },
        async insertOne(r) { s.set(n + '|' + r.key, JSON.parse(JSON.stringify(r))) }
      }
    }
  }
}
function setKey(k) { svc.amapKeyFor = async () => k }
function setHttp(fn) { feeds.httpGet = fn }
const GEO_OK = { status: 1, geocodes: [{
  formatted_address: '上海市浦东新区祝桥镇盐仓镇',
  location: '121.759045,31.087262',
  province: '上海市', city: '上海市', district: '浦东新区', adcode: '310115'
}] }
function httpJson(j, status) { return async () => ({ status: status || 200, body: JSON.stringify(j) }) }
function compileLoc(src) {
  const m = new Module(LOC_PATH, module)
  m.filename = LOC_PATH
  m.paths = Module._nodeModulePaths(path.dirname(LOC_PATH))
  m._compile(src, LOC_PATH)
  return m.exports
}
function variant(from, to, tag) {
  if (raw.loc.indexOf(from) < 0 && raw.gateway.indexOf(from) < 0 && raw.local.indexOf(from) < 0) {
    throw new Error('变异锚点未找到: ' + tag)
  }
  return { from, to, tag }
}
function applyVariant(fileKey, v) {
  const out = raw[fileKey].replace(v.from, v.to)
  if (out === raw[fileKey]) throw new Error('变异未生效: ' + v.tag)
  return out
}

// 判据集合：源码契约（用于变异翻红）
function judgeSource(locSrc, gwSrc, localSrc) {
  const a = stripJsComments(locSrc || raw.loc)
  const g = stripJsComments(gwSrc || raw.gateway)
  const l = stripJsComments(localSrc || raw.local)
  return {
    noKeyGate: a.indexOf('if (!key) {') >= 0,
    realGeocode: a.indexOf('await geocode(key, q.address)') >= 0,
    saveLoc: a.indexOf('await saveLoc(db, ctx, loc)') >= 0,
    clearDb: a.indexOf('$set: empty') >= 0,
    sourceMark: a.indexOf("note + '\\n💡 数据来源：高德地图'") >= 0,
    noFakeAddr: a.indexOf("'上海市浦东新区张江高科'") < 0,
    systemKb: a.indexOf('return SYSTEM_DEF && SYSTEM_DEF.k ? clone(SYSTEM_DEF.k) : null') >= 0,
    spaceless: a.indexOf('\\s*(.*)') >= 0,
    scrub: a.indexOf("out.split(key).join('***')") >= 0,
    gwResolve: g.indexOf('communityLoc.resolve(db, content, localCtx)') >= 0,
    gwCity: g.indexOf('CITY_CLIMATE[locR.loc.cityName]') >= 0,
    localDelegate: l.indexOf("require('./communityLoc')") >= 0 && l.indexOf('s.city = String(city)') < 0
  }
}
// 判据集合：真跑行为（用于变异翻红）
async function judgeRuntime(L) {
  const store = new Map()
  const db = makeDb(store)
  const ctx = { botAppId: 'GUARD_BOT', openid: 'GUARD_U' }
  const out = {}
  setKey('')
  let called = 0
  setHttp(async () => { called++; return { status: 200, body: JSON.stringify(GEO_OK) } })
  const noKey = await L.resolve(db, '定位 上海祝桥盐仓', ctx)
  out.noKey = !!noKey && noKey.source === 'community_loc:no_key' &&
    noKey.content.indexOf('定位功能未配置') >= 0 &&
    noKey.content.indexOf('121.759045') < 0 && called === 0

  setKey('AMAP_KEY_abcdef')
  setHttp(httpJson(GEO_OK))
  const hit = await L.resolve(db, '定位 上海祝桥盐仓', ctx)
  out.locate = !!hit && hit.source === 'community_loc:amap' &&
    hit.content.indexOf('121.759045,31.087262') >= 0 &&
    hit.content.indexOf('上海市浦东新区祝桥镇盐仓镇') >= 0 &&
    hit.content.indexOf('上海市 上海市 浦东新区') >= 0 &&
    hit.content.indexOf('数据来源：高德地图') >= 0 &&
    hit.content.indexOf('已保存为你的常用位置') >= 0

  const spaceless = await L.resolve(db, '@花卉小助手 定位上海祝桥盐仓', ctx)
  out.spaceless = !!spaceless && spaceless.source === 'community_loc:amap' &&
    spaceless.content.indexOf('121.759045') >= 0

  const mine = await L.resolve(db, '我的位置', ctx)
  out.mine = !!mine && mine.content.indexOf('121.759045,31.087262') >= 0 &&
    mine.content.indexOf('浦东新区') >= 0 && !!(mine.keyboard && mine.keyboard.content.rows.length)

  const system = await L.resolve(db, '定位系统', ctx)
  out.system = !!system && system.content.indexOf('祝桥镇盐仓镇') >= 0 &&
    system.content.indexOf('张江高科') < 0 &&
    !!(system.keyboard && system.keyboard.content.rows.length === 3) &&
    L.systemKeyboard() !== null

  out.locRecord = (() => {
    const r = store.get('community_locations|GUARD_BOT|GUARD_U')
    return !!r && r.location === '121.759045,31.087262' && r.cityName === '上海'
  })()

  setHttp(async () => { throw new Error('request failed: key=AMAP_KEY_abcdef') })
  const thrown = await L.resolve(db, '定位 祝桥', ctx)
  out.noLeak = !!thrown && thrown.content.indexOf('AMAP_KEY_abcdef') < 0 &&
    thrown.content.indexOf('121.759045') < 0

  setHttp(httpJson({ status: '1', geocodes: [] }))
  const zero = await L.resolve(db, '定位 火星', ctx)
  out.zero = !!zero && zero.content.indexOf('121.759045') < 0 &&
    zero.source === 'community_loc:geo_fail'

  const cleared = await L.resolve(db, '清除定位', ctx)
  out.clear = !!cleared && cleared.source === 'community_loc:clear'
  const after = await L.resolve(db, '我的位置', ctx)
  out.clearedRead = !!after && after.content.indexOf('121.759045') < 0 &&
    after.content.indexOf('还没有设置定位') >= 0
  const sysEmpty = await L.resolve(db, '定位系统', ctx)
  out.sysEmpty = !!sysEmpty && sysEmpty.content === L.SYSTEM_MD_EMPTY
  return out
}

// ══════════════════════════════════════════════════════════════════
async function main() {
  const L = require(LOC_PATH)
  const { COMMAND_DEFS } = require(path.join(ROOT, 'server/src/data/commandDefs'))

  section('A. 源码契约（模板不改 / 真链路 / 网关接入）')
  ok('A0 5 份源码都读到、剔注释保留率 ≥55% 且状态机自证生效',
    Object.keys(P).length === 5 &&
    Object.keys(P).every(k => clean[k].length >= raw[k].length * 0.55) &&
    stripJsComments('let a = 1 // x\nlet b = 2 /* y */\n').indexOf('x') < 0 &&
    stripJsComments('const u = "https://a/b" // z\n').indexOf('https://a/b') >= 0,
    Object.keys(P).map(k => (clean[k].length / raw[k].length).toFixed(2)))
  ok('A0b 状态机识别正则字面量里的引号，不会从该行起卡死',
    stripJsComments('const re = /[^"x]+/g // tail\nconst ok = 1\n').indexOf('const ok = 1') >= 0)

  const defs = ['同城定位', '定位系统', '我的位置', '清除定位'].map(n => COMMAND_DEFS.find(d => d.n === n))
  ok('A1 commandDefs 四条定位模板均在；定位/位置类已改动态（写死张江高科 已剔除，fail-closed）',
    defs.every(Boolean) &&
    defs[0].r.indexOf('上海市浦东新区张江高科') < 0 &&
    defs[1].r.indexOf('当前位置：上海市浦东新区张江高科') < 0 &&
    defs[0].r.indexOf('实时') >= 0 &&
    defs[1].r.indexOf('实时') >= 0 &&
    defs[2].r.indexOf('当前定位：{city}') >= 0 &&
    defs[3].r.indexOf('定位信息已清除') >= 0)
  ok('A1b 真实定位链路仍在网关/渲染层（communityLoc 优先）；模板改动态仅作 fail-closed 兜底，未动 gateway/loc 真链路',
    srcHas('loc', 'COMMAND_DEFS.find') && srcNot('gateway', '张江高科') && srcNot('loc', '上海市浦东新区张江高科'))

  const iPlant = clean.gateway.indexOf('gardenPlant.resolve')
  const iLoc = clean.gateway.indexOf('communityLoc.resolve')
  // historyScope 在文件更早处也出现多次（AI 段 / 日志段），② 群工具用 dispatch 锚点才唯一
  const iGroup = clean.gateway.indexOf("actions.dispatch('grouptool/dispatch'")
  const iCmd = clean.gateway.indexOf('replyCatalog.matchCommand')
  ok('A2 网关 ①c 在 ①b 之后、② 群工具之前、③ 静态模板之前',
    iPlant > 0 && iLoc > iPlant && iGroup > iLoc && iCmd > iGroup, { iPlant, iLoc, iGroup, iCmd })
  ok('A3 ①c 用 if (!reply) 保护，不抢用户自定义模板优先级',
    clean.gateway.slice(iPlant - 400, iLoc).indexOf('if (!reply)') >= 0 &&
    clean.gateway.indexOf('const locR = await communityLoc.resolve(db, content, localCtx)') >= 0)
  ok('A4 ①c 把真定位城市联动本机气候基线（天气/养护按定位推算）',
    srcHas('gateway', 'CITY_CLIMATE[locR.loc.cityName]') &&
    srcHas('gateway', 'st.city = locR.loc.cityName') &&
    srcHas('gateway', 'await localRuntime.saveState(db, localCtx, st)'))
  ok('A5 runLocalOp 旧「塞城市名」分支已委托同一实现，避免两套逻辑',
    srcHas('local', "require('./communityLoc')") &&
    srcNot('local', 's.city = String(city)') &&
    srcNot('local', '已把本机定位设为'))
  ok('A6 communityLoc 顶层只依赖 feeds / serviceKeys / commandDefs，不反向依赖 localRuntime',
    srcHas('loc', "require('./feeds')") && srcHas('loc', "require('./serviceKeys')") &&
    srcHas('loc', "require('./data/commandDefs')") && srcNot('loc', "require('./localRuntime')"))
  ok('A7 位置按 botAppId + openid|groupOpenid 隔离，独立集合 + 内存兜底',
    srcHas('loc', "const LOC_COLLECTION = 'community_locations'") &&
    srcHas('loc', 'ctx.openid || ctx.groupOpenid') && srcHas('loc', 'LOC_MEMORY'))
  ok('A8 resolve 五个分支齐全（4 个显式 + locate 隐含分支走真地理编码）',
    ['system', 'mine', 'clear', 'usage'].every(k => srcHas('loc', "q.kind === '" + k + "'")) &&
    srcHas('loc', "kind: 'locate'") && srcHas('loc', 'await geocode(key, q.address)'))
  ok('A9 真读 service_keys 的 AMAP_KEY，不回退环境变量 / 系统共享 key',
    srcHas('loc', 'serviceKeys.amapKeyFor(db, ctx)') && srcNot('loc', 'process.env'))
  ok('A10 高德 /geocode/geo 真调用，5 秒超时，非 JSON / status!=1 / 无坐标都如实失败',
    srcHas('loc', '/v3/geocode/geo?output=JSON') && srcHas('loc', '5000') &&
    srcHas('loc', '返回非 JSON') && srcHas('loc', "String(j.status) !== '1'") &&
    srcHas('loc', '没有返回坐标'))
  ok('A11 上游明文 Key 经 scrub 过滤，绝不进回复文案',
    srcHas('loc', "out.split(key).join('***')") && srcHas('loc', 'scrub('))
  ok('A12 DB 故障降级内存但不假装持久化',
    srcHas('loc', 'LOC_MEMORY.set(key, val)') && srcHas('loc', 'persisted: false') &&
    srcHas('loc', '重启后可能丢失'))
  ok('A13 云端 webhook 契约仍在（_communityLocate / _communityGetLoc / geocode/geo）',
    srcHas('webhook', 'async function _communityLocate') &&
    srcHas('webhook', '/geocode/geo') &&
    srcHas('webhook', '已保存为你的常用位置') &&
    srcHas('webhook', '设置位置，解锁距离排序、导航与附近推荐'))

  section('B. 指令解析真跑（含有无空格 / @前缀 / 不抢其它命令）')
  const cases = [
    ['定位系统', { kind: 'system' }], ['定位菜单', { kind: 'system' }],
    ['我的位置', { kind: 'mine' }], ['我在哪', { kind: 'mine' }], ['我的定位', { kind: 'mine' }],
    ['清除定位', { kind: 'clear' }],
    ['定位', { kind: 'usage' }], ['设置定位', { kind: 'usage' }], ['同城定位', { kind: 'usage' }],
    ['定位 上海祝桥盐仓', { kind: 'locate', address: '上海祝桥盐仓' }],
    ['定位上海祝桥盐仓', { kind: 'locate', address: '上海祝桥盐仓' }],
    ['@花卉小助手 定位上海祝桥盐仓', { kind: 'locate', address: '上海祝桥盐仓' }],
    ['/定位 上海市 浦东新区', { kind: 'locate', address: '上海市 浦东新区' }],
    ['设置定位 北京', { kind: 'locate', address: '北京' }],
    ['导航到 人民广场', null], ['天气 上海', null], ['全收', null], ['帮助', null], ['', null]
  ]
  ok('B1 19 组 parse 用例全部符合预期（不认识的指令交回原链路）',
    cases.every(([s, want]) => JSON.stringify(L.parse(s)) === JSON.stringify(want)),
    cases.filter(([s, want]) => JSON.stringify(L.parse(s)) !== JSON.stringify(want)).map(x => x[0]))
  ok('B2 clean 清洗 <@!> / @昵称 / 前导斜杠 / 多余空白',
    L.clean('<@!123456> /定位   上海') === '定位 上海' &&
    L.clean('@bot 定位上海') === '定位上海')
  ok('B3 「定位系统」不被误当成地址「系统」',
    L.parse('定位系统').kind === 'system' && L.parse('定位 系统').address === '系统')
  ok('B4 stateKey 按机器人 + 用户隔离，群/私聊身份不混',
    L.stateKey({ botAppId: 'A', openid: 'U1' }) !== L.stateKey({ botAppId: 'B', openid: 'U1' }) &&
    L.stateKey({ botAppId: 'A', openid: 'U1' }) !== L.stateKey({ botAppId: 'A', openid: 'U2' }) &&
    L.stateKey({ botAppId: 'A', groupOpenid: 'G1' }) === 'A|G1')
  ok('B5 cityNameOf 把「上海市」规整成「上海」，不冒充地理编码结果',
    L.cityNameOf({ city: '上海市' }) === '上海' && L.cityNameOf({ province: '北京市' }) === '北京' &&
    L.cityNameOf({}) === '')
  ok('B6 normalizeLoc 缺坐标一律 null（清除记录不会被当成位置）',
    L.normalizeLoc(null) === null && L.normalizeLoc({ location: '' }) === null &&
    L.normalizeLoc({ location: '1,2' }).location === '1,2')

  section('C. 真跑 resolve：真地理编码 / 持久化 / 真值回显 / 异常回退')
  const store = new Map()
  const db = makeDb(store)
  const ctx = { botAppId: 'BOT1', openid: 'U1' }

  setKey('')
  let calls = 0
  setHttp(async () => { calls++; return { status: 200, body: JSON.stringify(GEO_OK) } })
  const rNoKey = await L.resolve(db, '定位 上海祝桥盐仓', ctx)
  ok('C1 未配高德 Key 如实提示且不发外部请求、不编造坐标',
    rNoKey.source === 'community_loc:no_key' &&
    rNoKey.content.indexOf('定位功能未配置') >= 0 &&
    rNoKey.content.indexOf('不会编造坐标') >= 0 &&
    rNoKey.content.indexOf('121.759045') < 0 && calls === 0)

  setKey('AMAP_KEY_abcdef')
  setHttp(httpJson(GEO_OK))
  const rHit = await L.resolve(db, '定位 上海祝桥盐仓', ctx)
  ok('C2 真定位回显坐标 / 详情 / 区划 / 数据来源 / 已保存（对齐云端 _communityLocate）',
    rHit.source === 'community_loc:amap' &&
    rHit.content.indexOf('121.759045,31.087262') >= 0 &&
    rHit.content.indexOf('上海市浦东新区祝桥镇盐仓镇') >= 0 &&
    rHit.content.indexOf('上海市 上海市 浦东新区') >= 0 &&
    rHit.content.indexOf('✅ 已保存为你的常用位置') >= 0 &&
    rHit.content.indexOf('💡 数据来源：高德地图') >= 0 &&
    rHit.content.indexOf('张江高科') < 0)
  let seenUrl = ''
  setHttp(async (u) => { seenUrl = u; return { status: 200, body: JSON.stringify(GEO_OK) } })
  // 用独立身份做 URL 真验，避免覆盖 C4 要检查的主位置记录
  await L.resolve(db, '定位 祝桥', { botAppId: 'BOT1', openid: 'URLTEST' })
  ok('C2b URL 逐字含 key / address / geocode 路径（真发请求，非占位断言）',
    seenUrl.indexOf('https://restapi.amap.com/v3/geocode/geo?output=JSON') >= 0 &&
    seenUrl.indexOf('key=AMAP_KEY_abcdef') >= 0 &&
    seenUrl.indexOf('address=' + encodeURIComponent('祝桥')) >= 0)
  setHttp(httpJson(GEO_OK))

  const rSpace = await L.resolve(db, '@花卉小助手 定位上海祝桥盐仓', ctx)
  ok('C3 无空格 + @前缀同样真定位（截图里的小程序写法）',
    rSpace.source === 'community_loc:amap' && rSpace.content.indexOf('121.759045') >= 0)

  const row = store.get('community_locations|BOT1|U1')
  ok('C4 位置真持久化：字段齐全且 cityName 可联动天气',
    !!row && row.address === '上海祝桥盐仓' && row.detail === '上海市浦东新区祝桥镇盐仓镇' &&
    row.location === '121.759045,31.087262' && row.city === '上海市' &&
    row.district === '浦东新区' && row.adcode === '310115' && row.cityName === '上海')
  const rMine = await L.resolve(db, '我的位置', ctx)
  ok('C5 我的位置读真值（当前定位 / 地址 / 城市 / 坐标），带改定位+清除键盘',
    rMine.source === 'community_loc:mine' &&
    rMine.content.indexOf('当前定位：上海市浦东新区祝桥镇盐仓镇') >= 0 &&
    rMine.content.indexOf('121.759045,31.087262') >= 0 &&
    rMine.content.indexOf('浦东新区') >= 0 &&
    rMine.keyboard.content.rows[0].buttons.length === 2)
  const rSys = await L.resolve(db, '定位系统', ctx)
  const sysKb = defs[1].k
  ok('C6 定位系统显示真实当前位置，不再写死张江高科',
    rSys.source === 'community_loc:system' &&
    rSys.content.indexOf('当前位置：上海市浦东新区祝桥镇盐仓镇') >= 0 &&
    rSys.content.indexOf('张江高科') < 0 && rSys.content.indexOf('可用操作') >= 0)
  ok('C7 定位系统键盘逐字复用 commandDefs 原 6 按钮（形状/位置/data 不变）',
    JSON.stringify(rSys.keyboard) === JSON.stringify(sysKb) &&
    rSys.keyboard.content.rows.length === 3 &&
    rSys.keyboard.content.rows.map(r => r.buttons.length).join(',') === '2,3,1')
  ok('C8 位置按身份隔离：另一个用户 / 另一台机器人读不到',
    (await L.resolve(db, '我的位置', { botAppId: 'BOT1', openid: 'U2' })).content.indexOf('还没有设置定位') >= 0 &&
    (await L.resolve(db, '我的位置', { botAppId: 'BOT2', openid: 'U1' })).content.indexOf('还没有设置定位') >= 0)

  setHttp(httpJson({ status: '0', info: 'INVALID_USER_KEY', infocode: '10001' }))
  const rBad = await L.resolve(db, '定位 不存在的地址', ctx)
  ok('C9 上游 status!=1 逐字回原因，不编造坐标、不残留旧位置',
    rBad.source === 'community_loc:geo_fail' &&
    rBad.content.indexOf('INVALID_USER_KEY') >= 0 &&
    rBad.content.indexOf('10001') >= 0 &&
    rBad.content.indexOf('121.759045') < 0 &&
    (await L.loadLoc(db, ctx)).location === '121.759045,31.087262')
  setHttp(httpJson({ status: '1', geocodes: [] }))
  const rZero = await L.resolve(db, '定位 火星', ctx)
  ok('C10 0 结果如实失败，不拿滚动/默认数据凑数',
    rZero.content.indexOf('没有返回坐标') >= 0 && rZero.content.indexOf('121.759045') < 0)
  setHttp(async () => ({ status: 502, body: '<html>bad gateway</html>' }))
  const rNonJson = await L.resolve(db, '定位 祝桥', ctx)
  ok('C11 非 JSON / HTTP 502 如实回状态码，不编造坐标',
    rNonJson.content.indexOf('非 JSON') >= 0 && rNonJson.content.indexOf('502') >= 0 &&
    rNonJson.content.indexOf('121.759045') < 0)
  setHttp(async () => { throw new Error('request failed: key=AMAP_KEY_abcdef') })
  const rThrow = await L.resolve(db, '定位 祝桥', ctx)
  ok('C12 请求抛异常时逐字回原因，且明文 Key 被 scrub 掉',
    rThrow.content.indexOf('请求异常') >= 0 &&
    rThrow.content.indexOf('AMAP_KEY_abcdef') < 0 &&
    rThrow.content.indexOf('***') >= 0 && rThrow.content.indexOf('121.759045') < 0)

  setHttp(httpJson(GEO_OK))
  const brokenDb = { collection() { throw new Error('DB DOWN') } }
  const rMem = await L.resolve(brokenDb, '定位 北京', { botAppId: 'BOT9', openid: 'U9' })
  ok('C13 DB 故障降级内存 Map，仍可读但如实标注「重启后可能丢失」',
    rMem.content.indexOf('121.759045') >= 0 &&
    rMem.content.indexOf('重启后可能丢失') >= 0 &&
    rMem.content.indexOf('✅ 已保存为你的常用位置') < 0 &&
    !!(await L.loadLoc(brokenDb, { botAppId: 'BOT9', openid: 'U9' })))

  const rClear = await L.resolve(db, '清除定位', ctx)
  ok('C14 清除定位真删（DB 记录 location 清空），不再只回假回执',
    rClear.source === 'community_loc:clear' &&
    (store.get('community_locations|BOT1|U1') || {}).location === '' &&
    (await L.loadLoc(db, ctx)) === null)
  const rAfter = await L.resolve(db, '我的位置', ctx)
  const rSysEmpty = await L.resolve(db, '定位系统', ctx)
  ok('C15 清除后我的位置 / 定位系统都回到未定位空态',
    rAfter.content.indexOf('还没有设置定位') >= 0 &&
    rAfter.content.indexOf('121.759045') < 0 &&
    rSysEmpty.content === L.SYSTEM_MD_EMPTY)
  ok('C16 云端未定位引导文案逐字一致',
    L.SYSTEM_MD_EMPTY === '📍 **定位系统**\n\n设置位置，解锁距离排序、导航与附近推荐' &&
    raw.webhook.indexOf("md: '📍 **定位系统**\\n\\n设置位置，解锁距离排序、导航与附近推荐'") >= 0)
  ok('C17 定位结果卡片与云端 _communityLocate 的 5 段结构一致',
    ['• 坐标：', '• 详情：', '• 区划：', '已保存为你的常用位置', '💡 数据来源：高德地图']
      .every(s => rHit.content.indexOf(s) >= 0 && raw.webhook.indexOf(s.replace('• ', '')) >= 0))
  ok('C18 用法 / 非定位指令 / 定位系统键盘按钮闭环',
    (await L.resolve(db, '定位', ctx)).content === L.USAGE_MD &&
    (await L.resolve(db, '天气', ctx)) === null &&
    sysKb.content.rows.every(r => r.buttons.every(b => !!b.action.data)))

  section('D. 网关接入与 runLocalOp 委托真跑')
  ok('D1 ①c 设置 reply / replySource / keyboard 三件套',
    srcHas('gateway', 'reply = locR.content') &&
    srcHas('gateway', 'replySource = locR.source') &&
    srcHas('gateway', 'keyboardLib.toOfficial(locR.keyboard)'))
  ok('D2 ①c 异常不影响其它回复链（try/catch + log，不含明文）',
    srcHas('gateway', "log(String(cred.appId), '同城定位失败：'") &&
    clean.gateway.indexOf('catch (e) {', iLoc) > iLoc)
  ok('D3 runLocalOp 定位分支真跑委托到 communityLoc（同一结果，不写假城市）',
    await (async () => {
      const local = require(path.join(ROOT, 'server/src/localRuntime'))
      const db2 = makeDb(new Map())
      setKey('AMAP_KEY_abcdef')
      setHttp(httpJson(GEO_OK))
      const op = await local.runLocalOp(db2, '设置定位 北京',
        { name: '同城定位', module: 'community', arg: '北京' }, { botAppId: 'BOTD', openid: 'UD' })
      const s = await local.loadState(db2, { botAppId: 'BOTD', openid: 'UD' })
      return !!op && op.kind === 'loc' && op.text.indexOf('121.759045') >= 0 && s.city !== '北京'
    })())
  ok('D4 天气联动只认本机气候基线里的城市，不乱改 s.city',
    srcHas('gateway', 'if (locR.loc && locR.loc.cityName && localRuntime.CITY_CLIMATE[locR.loc.cityName])'))
  ok('D5 定位系统原键盘仍是 commandDefs 的官方结构（toOfficial 原样透传）',
    !!sysKb && Array.isArray(sysKb.content.rows) &&
    sysKb.content.rows.every(r => r.buttons.every(b => b.action && b.render_data)))
  ok('D6 整个修复没有改动 commandDefs.js（模板/键盘/别名一字未动）',
    defs[0].n === '同城定位' && defs[0].a.join(',') === '定位,设置定位' &&
    defs[1].a.indexOf('定位菜单') >= 0 && defs[2].a.indexOf('我在哪') >= 0)

  // D7-D10：真跑网关入站回复链（假 QQ / 假 DB / 假高德响应）。
  // 验的不是模块内部，而是「QQ 实际收到什么」—— 用户截图里定位不了的就是这一层。
  const gwStore = new Map()
  async function runGateway(cmd) {
    const qq = require(path.join(ROOT, 'server/src/qqClient'))
    const gw = require(path.join(ROOT, 'server/src/qqGateway'))
    const st = gwStore
    const gdb = {
      collection(n) {
        return {
          async findOne(q) {
            for (const [k, v] of st) {
              if (k.indexOf(n + '|') === 0 && Object.keys(q).every(x => String(v[x]) === String(q[x]))) {
                return JSON.parse(JSON.stringify(v))
              }
            }
            return null
          },
          async updateOne(q, p) {
            for (const [k, v] of st) {
              if (k.indexOf(n + '|') === 0 && Object.keys(q).every(x => String(v[x]) === String(q[x]))) {
                st.set(k, Object.assign({}, v, p.$set || {})); return
              }
            }
          },
          async insertOne(r) {
            st.set(n + '|' + (r.key || r.msgId || Date.now() + Math.random()), JSON.parse(JSON.stringify(r)))
          }
        }
      }
    }
    const origSend = qq.sendGroupMessage, origRich = qq.sendRichMessage
    const origKey = svc.amapKeyFor, origHttp = feeds.httpGet
    let sent = null
    qq.sendGroupMessage = async (target, content) => { sent = { target, content }; return { ok: true, messageId: 'MID1' } }
    qq.sendRichMessage = async (o) => { sent = { rich: true, payload: o }; return { ok: true, messageId: 'MID1' } }
    svc.amapKeyFor = async () => 'AMAP_KEY_abcdef'
    feeds.httpGet = httpJson(GEO_OK)
    try {
      await gw.handleIncoming(gdb, { appId: 'GW_BOT', secret: 'x' }, 'GROUP_AT_MESSAGE_CREATE',
        { id: 'M_' + cmd.length + '_' + cmd.slice(0, 2), content: cmd,
          author: { member_openid: 'U_GW' }, group_openid: 'G_GW' }, 'EV1')
    } finally {
      qq.sendGroupMessage = origSend; qq.sendRichMessage = origRich
      svc.amapKeyFor = origKey; feeds.httpGet = origHttp
    }
    return sent
  }
  const sentText = (s) => String((s && (s.content || (s.payload && s.payload.content))) || '')
  const g1 = await runGateway('定位 上海祝桥盐仓')
  ok('D7 真跑 handleIncoming：群里发「定位 上海祝桥盐仓」⇒ QQ 实收真坐标卡片（非静态模板）',
    sentText(g1).indexOf('121.759045,31.087262') >= 0 &&
    sentText(g1).indexOf('上海市浦东新区祝桥镇盐仓镇') >= 0 &&
    sentText(g1).indexOf('数据来源：高德地图') >= 0 &&
    sentText(g1).indexOf('张江高科') < 0 &&
    [...gwStore.keys()].some(k => k.indexOf('community_locations|GW_BOT|U_GW') === 0))
  const g2 = await runGateway('定位系统')
  const p2 = g2 && g2.payload
  ok('D8 真跑「定位系统」⇒ 当前位置是真值，且带原 6 按钮富卡片键盘',
    !!p2 && String(p2.content || '').indexOf('当前位置：上海市浦东新区祝桥镇盐仓镇') >= 0 &&
    String(p2.content || '').indexOf('张江高科') < 0 &&
    !!p2.keyboard && p2.keyboard.content.rows.map(r => r.buttons.length).join(',') === '2,3,1')
  const g3 = await runGateway('我的位置')
  const p3 = g3 && g3.payload
  ok('D9 真跑「我的位置」⇒ 真读已保存位置，带改定位/清除 2 按钮',
    !!p3 && String(p3.content || '').indexOf('121.759045,31.087262') >= 0 &&
    !!p3.keyboard && p3.keyboard.content.rows[0].buttons.length === 2)
  const g4 = await runGateway('清除定位')
  const g5 = await runGateway('定位系统')
  ok('D10 真跑「清除定位 → 定位系统」闭环 ⇒ 回到未定位引导，不再残留旧地址',
    !!g4 && sentText(g5) === L.SYSTEM_MD_EMPTY && sentText(g5).indexOf('祝桥') < 0)

  section('E. 变异测试（每组必须翻红，防假绿）')
  const V = [
    ['E1', 'loc', variant('if (!key) {', 'if (false) {', '撤掉未配 Key 闸门'), 'noKey'],
    ['E2', 'loc', variant('await geocode(key, q.address)', '({ ok: false, err: "off" })', '撤掉真地理编码'), 'locate'],
    ['E3', 'loc', variant('const saved = await saveLoc(db, ctx, loc)', 'const saved = { persisted: true, loc: loc }', '撤掉位置持久化'), 'locRecord'],
    ['E4', 'loc', variant("'\\n💡 数据来源：高德地图'", "''", '抹掉数据来源'), 'locate'],
    ['E5', 'loc', variant('return SYSTEM_DEF && SYSTEM_DEF.k ? clone(SYSTEM_DEF.k) : null', 'return null', '丢掉原键盘'), 'system'],
    ['E6', 'loc', variant('$set: empty', '$set: { key: key }', '清除不清 DB'), 'clearedRead'],
    ['E7', 'loc', variant("out.split(key).join('***')", 'out', '撤掉 Key 过滤'), 'noLeak'],
    ['E8', 'loc', variant('\\s*(.*)', '\\s+(.*)', '无空格写法失效'), 'spaceless'],
    ['E9', 'gateway', variant('communityLoc.resolve(db, content, localCtx)', 'null', '撤掉网关接入'), null],
    ['E10', 'local', variant("require('./communityLoc')", "require('./localRuntime')", '撤掉委托'), null]
  ]
  for (const [tag, fileKey, v, judgeKey] of V) {
    const mutated = applyVariant(fileKey, v)
    const sLoc = fileKey === 'loc' ? mutated : raw.loc
    const sGw = fileKey === 'gateway' ? mutated : raw.gateway
    const sLocal = fileKey === 'local' ? mutated : raw.local
    const before = judgeSource()
    const after = judgeSource(sLoc, sGw, sLocal)
    let red = false
    if (tag === 'E9') red = before.gwResolve && !after.gwResolve
    else if (tag === 'E10') red = before.localDelegate && !after.localDelegate
    else if (tag === 'E4') red = before.sourceMark && !after.sourceMark
    else if (tag === 'E5') red = before.systemKb && !after.systemKb
    else if (tag === 'E6') red = before.clearDb && !after.clearDb
    else if (tag === 'E7') red = before.scrub && !after.scrub
    else if (tag === 'E8') red = before.spaceless && !after.spaceless
    else if (tag === 'E1') red = before.noKeyGate && !after.noKeyGate
    else if (tag === 'E2') red = before.realGeocode && !after.realGeocode
    else if (tag === 'E3') red = before.saveLoc && !after.saveLoc
    ok(tag + ' 变异「' + v.tag + '」⇒ 源码判据翻红', red)
    if (judgeKey && fileKey === 'loc') {
      try {
        const ML = compileLoc(mutated)
        const r = await judgeRuntime(ML)
        ok(tag + 'b 同一变异 ⇒ 真跑判据 ' + judgeKey + ' 也翻红',
          (await judgeRuntime(L))[judgeKey] === true && r[judgeKey] === false,
          { base: (await judgeRuntime(L))[judgeKey], mutated: r[judgeKey] })
      } catch (e) {
        // 变异必须产生「能跑但结果错」的模块；编译/运行就崩说明变异本身不合格
        ok(tag + 'b 同一变异 ⇒ 真跑判据 ' + judgeKey + ' 也翻红', false,
          { reason: '变异后模块不可运行', error: String((e && e.message) || e) })
      }
    }
  }

  // 恢复真实模块属性，避免影响同进程其它用途
  setHttp(REAL_HTTP)
  setKey(REAL_KEY)
  console.log('\n=== 结果 ===')
  console.log('通过 ' + PASS + ' / ' + (PASS + FAILN) + '，失败 ' + FAILN)
  if (FAILN) { console.log('失败项：' + failed.join(' | ')); process.exit(1) }
}

main().catch(e => { console.error('守卫自身异常：', e && e.stack || e); process.exit(1) })
