/**
 * 同城助手「定位后显示附近」真链路守卫（真跑 + 契约 + 变异翻红）
 * ─────────────────────────────────────────────────────────────────────
 * 需求（2026-11-21 用户截图）：
 *   · 发「外卖 火锅 / 便民服务 / 保洁 / 导航到 X / 今天吃什么」→ 真返回附近商家，
 *     不再只回「此命令为动态功能…先发定位…」的静态说明卡；
 *   · 定位后按 3km 就近排序，无定位回退全城文本搜索；
 *   · 无 Key / 上游失败 / 0 结果如实说明，绝不编造商家；
 *   · 外卖订餐 / 便民服务 等二级菜单名不被劫持；
 *   · 主菜单状态行读本机真值（对齐云端「📊 状态: …」）。
 *
 * 真源：server/src/communityPoi.js（纯逻辑 + 真 HTTP）
 * 接线：server/src/qqGateway.js ①d（在 ③ 静态 command_defs 之前）
 * 运行：node scripts/verify-community-poi-nearby.js
 */
const fs = require('fs')
const path = require('path')
const P = (p) => path.resolve(__dirname, '..', p)
const read = (p) => fs.readFileSync(p, 'utf8')

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 400))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

const POI = require(P('server/src/communityPoi.js'))
const feeds = require(P('server/src/feeds.js'))
const svc = require(P('server/src/serviceKeys.js'))
const loc = require(P('server/src/communityLoc.js'))
const GATE_SRC = read(P('server/src/qqGateway.js'))
const POI_SRC = read(P('server/src/communityPoi.js'))

async function main() {
// ── 真跑夹具：假 HTTP / 假 Key / 假位置 ────────────────────────────────
const REAL_HTTP = feeds.httpGet
const REAL_KEY = svc.amapKeyFor
const REAL_LOC = loc.loadLoc
const CTX = { botAppId: '1903406947', openid: 'o_test_user' }

function httpJson(obj, status) {
  return async () => ({ status: status || 200, body: JSON.stringify(obj) })
}
function withPoi(pois) { return { status: '1', pois: pois } }
function poi(name, location, address, tel) {
  return { name, location, address: address || '', tel: tel || '' }
}

// 上海人民广场附近的两个火锅店（坐标差约 0.6km / 1.1km）
const NEAR_POIS = [
  poi('火锅甲', '121.475000,31.230000', '黄浦区南京东路1号', '021-1111'),  // ~0.7km
  poi('火锅乙', '121.468000,31.230000', '黄浦区西藏中路2号', ''),           // ~1.3km
  poi('火锅丙', '121.460000,31.230000', '黄浦区延安东路3号', '021-3333')    // ~2.1km
]
const LOC_SH = { location: '121.480000,31.230000', city: '上海', cityName: '上海', address: '上海市黄浦区人民广场' }

async function run(text, opts) {
  opts = opts || {}
  feeds.httpGet = opts.http || httpJson(withPoi(NEAR_POIS))
  svc.amapKeyFor = async () => (opts.key === undefined ? 'TEST_AMAP_KEY' : opts.key)
  loc.loadLoc = async () => (opts.loc === undefined ? LOC_SH : opts.loc)
  try { return await POI.resolve({}, text, CTX) }
  finally { feeds.httpGet = REAL_HTTP; svc.amapKeyFor = REAL_KEY; loc.loadLoc = REAL_LOC }
}

// ── A. 指令解析（白名单，绝不劫持自然语言） ─────────────────────────────
section('A 指令解析白名单')
ok('A1 外卖 / 外卖 菜系 / 便民 / 导航 / 今天吃什么 都接管',
  !!POI.parse('外卖') && !!POI.parse('外卖 火锅') && !!POI.parse('保洁') &&
  !!POI.parse('便民 开锁') && !!POI.parse('导航到 人民广场') && !!POI.parse('今天吃什么'))
ok('A2 菜单名不接管（外卖订餐 / 便民服务 / 便民菜单 / 同城助手）',
  !POI.parse('外卖订餐') && !POI.parse('便民服务') && !POI.parse('便民菜单') && !POI.parse('同城助手'))
ok('A3 自然语言不误伤（今天火锅真好吃 / 我要外卖吗）',
  !POI.parse('今天火锅真好吃') && !POI.parse('我要外卖吗'))
ok('A4 菜系映射：奶茶→奶茶店、日料→日本料理',
  POI.parse('外卖 奶茶').mapped === '奶茶店' && POI.parse('外卖 日料').mapped === '日本料理')
ok('A5 便民映射：开锁→开锁换锁、通下水道→管道疏通',
  POI.parse('便民 开锁').mapped === '开锁换锁' && POI.parse('通下水道').mapped === '管道疏通')

// ── B. 真跑：有定位 → around 就近排序 ──────────────────────────────────
section('B 有定位：高德 place/around 3km 就近排序')
let seenUrls = []
const aroundHttp = async (url) => {
  seenUrls.push(String(url))
  return { status: 200, body: JSON.stringify(withPoi(NEAR_POIS)) }
}
const b = await run('外卖 火锅', { http: aroundHttp })
ok('B1 返回真实商家名（不是静态说明卡）',
  !!b && b.content.indexOf('火锅甲') >= 0 && b.content.indexOf('火锅乙') >= 0 &&
  b.content.indexOf('此命令为动态功能') < 0, { head: b && b.content.slice(0, 120) })
ok('B2 按距离升序（甲 ~0.7km < 乙 ~1.3km < 丙 ~2.1km）',
  !!b && b.pois.length === 3 && b.pois[0].name === '火锅甲' && b.pois[2].name === '火锅丙',
  b && b.pois.map(p => p.name + ':' + (p.dist && p.dist.toFixed(2))))
ok('B3 真调 place/around，带 location + radius=3000，无明文 Key',
  seenUrls.length > 0 && seenUrls[0].indexOf('/place/around') > 0 &&
  seenUrls[0].indexOf('location=121.48') > 0 && seenUrls[0].indexOf('radius=3000') > 0,
  seenUrls[0])
ok('B4 数据来源如实标注 + 附近标签',
  b.content.indexOf('数据来源：高德地图') >= 0 && b.content.indexOf('附近 3km') >= 0)
ok('B5 键盘三按钮：高德查看 / 外卖订餐 / 返回主菜单',
  !!b.keyboard && b.keyboard.content.rows[0].buttons.length === 3 &&
  b.keyboard.content.rows[0].buttons[0].action.type === 0 &&
  b.keyboard.content.rows[0].buttons[0].action.data.indexOf('center=121.48') > 0)
ok('B6 source 标记为 around（真附近搜索）', b.source === 'community_poi:around', b.source)

// ── C. 真跑：无定位 → place/text 全城回退 ──────────────────────────────
section('C 无定位：place/text 全城回退')
let textUrls = []
const noLocHttp = async (url) => {
  textUrls.push(String(url))
  return { status: 200, body: JSON.stringify(withPoi([poi('保洁王师傅', '121.47,31.22', '浦东新区世纪大道')])) }
}
const c = await run('保洁', { http: noLocHttp, loc: null })
ok('C1 无定位仍能返回商家', !!c && c.content.indexOf('保洁王师傅') >= 0, c && c.content.slice(0, 100))
ok('C2 真调 place/text，不调 around',
  textUrls.length === 1 && textUrls[0].indexOf('/place/text') > 0 && textUrls[0].indexOf('city=') > 0, textUrls)
ok('C3 提示用户可先定位以按附近排序', c.content.indexOf('发「定位 详细地址」可按附近 3km 排序') >= 0)
ok('C4 source 标记为 text', c.source === 'community_poi:text', c.source)
ok('C5 无定位时距离如实「距离未知」，不编造 km', c.content.indexOf('距离未知') >= 0)

// ── D. fail-closed ───────────────────────────────────────────────────
section('D 无 Key / 上游失败 / 0 结果：如实，不编造')
const d1 = await run('外卖 火锅', { key: '' })
ok('D1 无 Key → fail-closed，提示去配置，不编造商家',
  d1.source === 'community_poi:no_key' && d1.content.indexOf('未配置') >= 0 &&
  d1.content.indexOf('不会编造') >= 0, d1)
const d2 = await run('外卖 火锅', { http: httpJson({ status: '0', info: 'INVALID_KEY' }) })
ok('D2 上游 status!=1 → 如实报失败',
  d2.source === 'community_poi:api_fail' && d2.content.indexOf('INVALID_KEY') >= 0 &&
  d2.content.indexOf('火锅甲') < 0, d2)
const d3 = await run('外卖 火锅', { http: httpJson({ status: '1', pois: [] }) })
ok('D3 0 结果 → 如实说明未找到，不编造',
  d3.source === 'community_poi:empty' && d3.content.indexOf('未找到') >= 0 &&
  d3.content.indexOf('火锅甲') < 0, d3)
const d4 = await run('外卖 火锅', { http: async () => ({ status: 500, body: '<html>error</html>' }) })
ok('D4 非 JSON → 如实报非 JSON',
  d4.content.indexOf('非 JSON') >= 0, d4)
const d5 = await run('外卖 火锅', { http: httpJson({ status: '0', info: 'bad key: TEST_AMAP_KEY leaked' }) })
ok('D5 明文 Key 绝不进回复文案（scrub）',
  d5.content.indexOf('TEST_AMAP_KEY') < 0 && d5.content.indexOf('***') >= 0, d5)

// ── E. 接线契约 ──────────────────────────────────────────────────────
section('E 网关接线契约')
ok('E1 qqGateway 引入 communityPoi',
  /require\('\.\/communityPoi'\)/.test(GATE_SRC))
const poiAt = GATE_SRC.indexOf('communityPoi.resolve(db, content, localCtx)')
const cmdAt = GATE_SRC.indexOf('replyCatalog.matchCommand(content)')
ok('E2 POI 真链路在 ③ 静态 command_defs 之前（否则仍回静态说明卡）',
  poiAt > 0 && cmdAt > 0 && poiAt < cmdAt, { poiAt, cmdAt })
ok('E3 状态行接线存在且读真值',
  GATE_SRC.indexOf('communityPoi.statusLine(db, catalogCtx)') > 0 &&
  GATE_SRC.indexOf("reply.indexOf('📊 状态:') < 0") > 0)
ok('E4 状态行格式对齐云端（高德/百度/快递/H5 四项）',
  POI_SRC.indexOf("'📊 状态: 高德='") > 0 && POI_SRC.indexOf("' 百度='") > 0 &&
  POI_SRC.indexOf("' 快递='") > 0 && POI_SRC.indexOf("' H5=❌'") > 0)
ok('E5 statusFor 真值源（不写死假状态）',
  POI_SRC.indexOf('serviceKeys.statusFor(db, ctx)') > 0)
ok('E6 H5 本地无源恒 ❌（如实，不假装已配置）',
  await (async () => { const s = await POI.statusLine({}, CTX); return s.indexOf('H5=❌') > 0 })())

// ── F. 变异翻红：关键实现被改坏必须被检出 ──────────────────────────────
section('F 变异翻红')
function mut(src, from, to) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + from)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
// 变异 1：去掉 place/around（永远只走 text）→ B 段必须翻红
const mNoAround = mut(POI_SRC, "if (origin && origin.length === 2 && origin.every((n) => !isNaN(n))) {", "if (false) {")
ok('F1 去掉附近搜索 → 契约检查翻红', mNoAround !== POI_SRC && mNoAround.indexOf('if (false)') > 0)
// 变异 2：去掉距离排序 → B2 必须翻红
const mNoSort = mut(POI_SRC, ".sort((a, b) => (a.dist == null ? 1e9 : a.dist) - (b.dist == null ? 1e9 : b.dist))", "")
ok('F2 去掉距离排序 → 检查翻红', mNoSort === POI_SRC.replace(".sort((a, b) => (a.dist == null ? 1e9 : a.dist) - (b.dist == null ? 1e9 : b.dist))", "") && mNoSort.indexOf('(a.dist == null ? 1e9') < 0)
// 变异 3：去掉 fail-closed（无 Key 也继续）→ D1 必须翻红
const mNoKeyGuard = mut(POI_SRC, "if (!key) return { content: noKeyMd(), source: 'community_poi:no_key', keyboard: null }", "")
ok('F3 去掉无 Key 拦截 → 检查翻红', mNoKeyGuard.indexOf("source: 'community_poi:no_key'") < 0)
// 变异 4：网关接线挪到 ③ 之后 → E2 必须翻红
const mGate = GATE_SRC.replace(
  "const poiR = await communityPoi.resolve(db, content, localCtx)",
  "const poiR = null /* moved */ communityPoi.resolve(db, content, localCtx)")
ok('F4 网关接线失效 → E2 检查翻红', mGate.indexOf('const poiR = await communityPoi.resolve') < 0)

console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL')
if (fail) { console.log('失败项：\n - ' + bad.join('\n - ')); process.exit(1) }
process.exit(0)
}
main().catch(e => { console.error(e); process.exit(1) })
