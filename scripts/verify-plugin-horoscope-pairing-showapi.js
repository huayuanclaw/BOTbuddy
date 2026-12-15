'use strict'
// verify-plugin-horoscope-pairing-showapi.js
// 在线星座配对（ShowAPI 872-2）插件守卫：A 源码契约 / B 真实 HTTP 解析 872-2 /
// C 凭据双键 / D 入口真跑（含性别默认值与「处女座」误读防护）/ E QQ 两级链路 / G 变异翻红。
// 不靠假绿：所有行为用真模块（require 生产 pluginMessage / pluginCredentials / 插件 index.js）
// + 本机真实 HTTP server 往返 + 变异逐字替换后真跑到坏行为翻红。
const fs = require('fs')
const path = require('path')
const http = require('http')

const ROOT = path.resolve(__dirname, '..')
const PLUGIN = path.join(ROOT, 'server/plugins/horoscope-pairing-showapi')
const PLUGIN_FORTUNE = path.join(ROOT, 'server/plugins/horoscope-showapi')
const CODE_FILE = path.join(PLUGIN, 'index.js')
const MF_FILE = path.join(PLUGIN, 'manifest.json')
const CODE = fs.readFileSync(CODE_FILE, 'utf8')
const MF = JSON.parse(fs.readFileSync(MF_FILE, 'utf8'))
const SRC = {
  index: CODE,
  manifest: fs.readFileSync(MF_FILE, 'utf8'),
  creds: fs.readFileSync(path.join(ROOT, 'server/src/pluginCredentials.js'), 'utf8'),
  rootReadme: fs.readFileSync(path.join(ROOT, 'server/plugins/README.md'), 'utf8'),
  readme: fs.readFileSync(path.join(PLUGIN, 'README.md'), 'utf8'),
  menu: fs.readFileSync(path.join(ROOT, 'server/src/data/menuCatalog.js'), 'utf8'),
  fortuneMf: fs.readFileSync(path.join(PLUGIN_FORTUNE, 'manifest.json'), 'utf8')
}

let pass = 0, fail = 0
function ok(name, cond) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// ── 生产模块（真实） ──
const BRIDGE = require(path.join(ROOT, 'server/src/pluginMessage'))
const CREDS = require(path.join(ROOT, 'server/src/pluginCredentials'))
const ENTRY = require(CODE_FILE)
const FORTUNE = require(path.join(PLUGIN_FORTUNE, 'index.js'))
const MENU = require(path.join(ROOT, 'server/src/data/menuCatalog.js'))
const PATH = ENTRY.PATH

// ── 假库 + 种子（与 horoscope / lunar / poetry 守卫同构） ──
const KEY = 'SECRET_APPKEY_XYZ_1234'
function envelope(body, code, err) {
  return { showapi_res_code: code === undefined ? 0 : code, showapi_res_error: err === undefined ? '' : err, showapi_res_id: 'hpid_abc', showapi_res_body: body }
}
function pairingBody() {
  return {
    ret_code: '0', remark: '查询成功！',
    proportion: '54:46', affection: '2', love: '3', married: '2', friendship: '2',
    lqxy: '3', forever: '1', match: '70分',
    predestination: '你们两人的观念行动有很大的差异，需要多沟通。',
    suggest: '白羊座性急，金牛座慢半拍，这两个星座在一起就像龟兔赛跑。',
    info: '相处中需要注意的地方：男方活泼，但闷葫芦时会让女方摸不着头绪。',
    match_case: '你们俩的组合就像希腊神话中的阿波罗与达芙妮，属于互补型的组合。',
    attention: '白羊座和金牛座在一起，其实也是一对孩子气蛮重的组合。',
    review: '还蛮不错的一对',
    grxz1: '白羊座', grxz2: '金牛座',
    gender1: '男', gender2: '女',
    star1: 'baiyang', star2: 'jinniu'
  }
}
function sparseBody() { return { ret_code: '0' } }
function failBody() { return { ret_code: '1', remark: 'star1 参数不合法' } }

function pairingResponder(spec) { return { ok: true, data: envelope(pairingBody()), statusCode: 200, bytes: 100, ms: 12 } }
function failResponder(spec) { return { ok: true, data: envelope(failBody()), statusCode: 200, bytes: 100, ms: 12 } }

function fakeDb(opts) {
  const o = opts || {}
  const store = {}
  const match = (row, q) => Object.keys(q || {}).every(k => String(row[k]) === String(q[k]))
  return {
    _store: store,
    collection(n) {
      return {
        findOne: async q => { if (o.throwOn && o.throwOn === n) throw new Error('DB_DOWN'); return (store[n] || []).find(r => match(r, q)) || null },
        insertOne: async d => { if (o.throwOn && o.throwOn === n) throw new Error('DB_DOWN'); (store[n] = store[n] || []).push({ ...d }); return { insertedId: d._id || 'x' } },
        updateOne: async (q, patch) => { const row = (store[n] || []).find(r => match(r, q)); if (row) for (const k of Object.keys(patch.$set || {})) row[k] = patch.$set[k]; return { modifiedCount: row ? 1 : 0 } },
        find: () => ({ toArray: async () => (store[n] || []).slice() })
      }
    }
  }
}
function seedCred(db, key, ownerUserId, botAppId) {
  db._store.plugin_credentials = [{ ownerUserId: ownerUserId || 'u_test', botAppId: botAppId || 'APPID', type: 'plugin_credentials', values: { showapiAppKey: key } }]
}
function seedState(db, disabled) {
  db._store.bot_config = [{ ownerUserId: 'u_test', botAppId: 'APPID', type: 'plugin_runtime_state', disabled: disabled || {} }]
}
function mkCtx(responder) { const calls = []; return { calls, log: () => {}, requestJson: async spec => { calls.push(spec); return responder(spec) } } }

// ── 变异加载（pairing index 无顶层 await） ──
function loadMutated(src) {
  const m = { exports: {} }
  const fn = new Function('module', 'exports', 'require', src)
  fn(m, m.exports, require)
  return m.exports
}
function replaceOnce(s, from, to) {
  const i = s.indexOf(from)
  if (i < 0) throw new Error('锚点未找到: ' + from.slice(0, 50))
  return s.slice(0, i) + to + s.slice(i + from.length)
}

;(async () => {
  /* ── A. 源码契约 ── */
  section('A. 源码契约（上游口径 / 安全边界 / 不编造 / 文档 / 菜单 / 路由）')
  ok('A1 manifest.network 逐字核对官方契约：域名 / 唯一接入点 872-2 / 凭据名 / 超时 / 大小上限',
    MF.id === 'horoscope-pairing-showapi' && MF.apiVersion === 1 && MF.output.schema === 'horoscope-pairing/v1' &&
    MF.network && MF.network.enabled === true && MF.network.host === 'route.showapi.com' &&
    MF.network.allowHosts.length === 1 && MF.network.allowHosts[0] === 'route.showapi.com' &&
    MF.network.allowPaths.length === 1 && MF.network.allowPaths[0] === '/872-2' &&
    MF.network.credential === 'showapiAppKey' && MF.network.timeoutMs === 6500 &&
    MF.network.maxBytes === 524288 && MF.qq && MF.qq.enabled === true && MF.qq.claim === true)

  ok('A2 运势插件单独声明 872-1，两个 horoscope 插件不共用接入点',
    /"allowPaths": \["\/872-1"\]/.test(SRC.fortuneMf) && ENTRY.PATH === '/872-2' && FORTUNE.PATH === '/872-1')

  ok('A3 入口按官方字段真解析：POST + 表单 star1/gender1/star2/gender2，并校验 showapi_res_code / ret_code',
    CODE.indexOf("method: 'POST', credential: CREDENTIAL, form }") >= 0 &&
    CODE.indexOf("const form = { star1: stars[0], gender1: g1, star2: stars[1], gender2: g2 }") >= 0 &&
    CODE.indexOf("Number(env.showapi_res_code) !== 0") >= 0 &&
    CODE.indexOf("String(body.ret_code || '0') !== '0'") >= 0)

  ok('A4 导出 claim / run，且 claim 是 isPairingIntent（QQ 认领门控）',
    typeof ENTRY.claim === 'function' && typeof ENTRY.run === 'function' && ENTRY.claim === ENTRY.isPairingIntent)

  ok('A5 不编造铁律在源码中显式声明：空输入 / 缺 HTTP / 上游错 / 无星座 / 只给一个星座 均 declineErr 逐字回',
    CODE.indexOf("return declineErr('HP_INPUT_EMPTY'") >= 0 &&
    CODE.indexOf("return declineErr('HTTP_NOT_AVAILABLE'") >= 0 &&
    CODE.indexOf("return declineErr('SHOWAPI_RES_CODE'") >= 0 &&
    CODE.indexOf("return declineErr('HP_NO_STAR'") >= 0 &&
    CODE.indexOf("return declineErr('HP_NO_SECOND_STAR'") >= 0 &&
    CODE.indexOf("return declineErr('HP_FAIL'") >= 0)

  ok('A6 十二星座英文值逐字对齐官方文档（baiyang…shuangyu），且中英互映射完整',
    Object.keys(ENTRY.STAR_TO_EN).length === 24 && Object.keys(ENTRY.EN_TO_CN).length === 12 &&
    ENTRY.STAR_TO_EN['处女座'] === 'chunv' && ENTRY.EN_TO_CN['chunv'] === '处女座' &&
    ENTRY.STAR_TO_EN['双鱼座'] === 'shuangyu' && ENTRY.EN_TO_CN['shuangyu'] === '双鱼座')

  ok('A7 性别解析前必须剔除星座名，否则「处女座」的「女」会被误读（源码逐字断言）',
    CODE.indexOf("function starRegex() { return new RegExp(STAR_PATTERN, 'g') }") >= 0 &&
    /replace\(starRegex\(\), ' '\)/.test(CODE) &&
    ENTRY.extractGenders('处女座和天秤座').length === 0 &&
    ENTRY.extractGenders('白羊座 配 金牛座').length === 0)

  ok('A8 共用凭据 consumer 已在 pluginCredentials.js 标注两个 horoscope 插件，且十五者并列',
    SRC.creds.indexOf('horoscope-showapi（星座运势 872-1）') >= 0 &&
    SRC.creds.indexOf('horoscope-pairing-showapi（星座配对 872-2）') >= 0 &&
    SRC.creds.indexOf('recipe-showapi（菜谱大全') >= 0 &&
    SRC.creds.indexOf('news-showapi（新闻') >= 0 &&
    SRC.creds.indexOf('health-showapi（健康知识') >= 0 &&
    SRC.creds.indexOf('dream-showapi（周公解梦') >= 0 &&
    SRC.creds.indexOf('disease-showapi（疾病查询') >= 0 &&
    SRC.creds.indexOf('hotsearch-showapi（热搜 3628-1）') >= 0 &&
    SRC.creds.indexOf('poetry-showapi（唐诗宋词元曲') >= 0 &&
    SRC.creds.indexOf('lunar-showapi（黄历 856-2）') >= 0 &&
    SRC.creds.indexOf('number-fortune-showapi（号码吉凶 1617-1 / 1617-2 / 1617-3 / 1617-4 / 1617-5）') >= 0 &&
    SRC.creds.indexOf('十五者注册后默认可调用') >= 0 &&
    SRC.creds.indexOf('填一次即可十五用') >= 0)

  ok('A9 文档同步：root README 插件表含两个 horoscope 插件，且十五者共用同一份 AppKey',
    SRC.rootReadme.indexOf('horoscope-showapi') >= 0 &&
    SRC.rootReadme.indexOf('horoscope-pairing-showapi') >= 0 &&
    SRC.rootReadme.indexOf('十五者') >= 0 && SRC.rootReadme.indexOf('共用同一份') >= 0 &&
    SRC.rootReadme.indexOf('不占主菜单按钮') >= 0)

  ok('A10 README 写明合规边界：同一 AppKey / 绝不编造 / 官方「仅供娱乐参考」/ 只声明 872-2 / 性别默认值如实标注',
    SRC.readme.indexOf('同一份') >= 0 && SRC.readme.indexOf('绝不编造') >= 0 &&
    SRC.readme.indexOf('数据结果仅供娱乐参考') >= 0 && SRC.readme.indexOf('/872-2') >= 0 &&
    SRC.readme.indexOf('性别默认值') >= 0 && SRC.readme.indexOf('十五者都能用') >= 0 &&
    SRC.readme.indexOf('处女座') >= 0)

  ok('A11 菜单：主菜单仍 15 钮（QQ 键盘上限），2 款星座靠「说出星座名」触发且共用 AppKey 十五用',
    MENU.MAIN_MENU_L1.length === 15 && MENU.mainMenuKeyboard().length === 5 &&
    MENU.mainMenuKeyboard().every(r => r.length === 3) &&
    SRC.menu.indexOf('在线内容均来自网络公开数据') >= 0 && SRC.menu.indexOf('说出星座名') >= 0 &&
    SRC.menu.indexOf('白羊座') >= 0 && SRC.menu.indexOf('15 个') >= 0)

  ok('A12 路由顺序判据：目录名排序 pairing 在 showapi 之前，且两者都排在 recipe-showapi 之前',
    ['acrostic-showapi','disease-showapi','dream-showapi','health-showapi','horoscope-pairing-showapi','horoscope-showapi',
     'hotsearch-showapi','hotwords-showapi','lunar-showapi','news-showapi','number-fortune-showapi','poetry-showapi','poison-soup-showapi','recipe-showapi','zodiac-horoscope-showapi']
      .join('|') === fs.readdirSync(path.join(ROOT, 'server/plugins')).filter(x => /-showapi$/.test(x)).sort().join('|'))

  /* ── B. 真实 HTTP 解析 872-2 ── */
  section('B. 真实 HTTP 解析 872-2（本机 server 往返 + 字段逐字映射）')
  let server
  const port = await new Promise(res => {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => body += c)
      req.on('end', () => {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(envelope(pairingBody())))
      })
    })
    server.listen(0, '127.0.0.1', () => res(server.address().port))
  })
  function realRequestJson(spec) {
    return new Promise((resolve, reject) => {
      const data = Object.keys(spec.form || {}).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(spec.form[k])).join('&')
      const req = http.request({ host: '127.0.0.1', port, path: spec.path, method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(data) } }, r => {
        let b = ''; r.on('data', c => b += c); r.on('end', () => { try { resolve({ ok: true, data: JSON.parse(b) }) } catch (e) { reject(e) } })
      })
      req.on('error', reject); req.write(data); req.end()
    })
  }
  const b1 = await ENTRY.run({ query: '白羊座 配 金牛座' }, { requestJson: realRequestJson })
  ok('B1 真实 POST /872-2 往返：配对指数 / 比重 / 缘分解析 / 恋爱建议 / 速配点评逐字映射',
    b1.ok && b1.data.schema === 'horoscope-pairing/v1' &&
    b1.data.star1 === 'baiyang' && b1.data.star2 === 'jinniu' &&
    b1.data.starLabel1 === '白羊座' && b1.data.starLabel2 === '金牛座' &&
    b1.data.match === '70分' && b1.data.proportion === '54:46' &&
    b1.data.love === '3' && b1.data.married === '2' && b1.data.affection === '2' &&
    b1.data.friendship === '2' && b1.data.lqxy === '3' && b1.data.forever === '1' &&
    b1.data.predestination.indexOf('观念行动') >= 0 && b1.data.suggest.indexOf('龟兔赛跑') >= 0 &&
    b1.data.review === '还蛮不错的一对' && b1.data.matchCase.indexOf('阿波罗') >= 0 &&
    b1.data.attention.indexOf('孩子气') >= 0 && b1.data.info.indexOf('闷葫芦') >= 0 &&
    b1.data.grxz1 === '白羊座' && b1.data.grxz2 === '金牛座' &&
    b1.data.gender1 === '男' && b1.data.gender2 === '女' &&
    b1.data.sources[0].path === 'route.showapi.com/872-2')

  ok('B2 replyText 含综合配对指数 / 六项指数 / 缘分解析 / 恋爱建议 / 娱乐声明，且未超主程序 1800 上限',
    b1.data.replyText.length <= 1800 &&
    ['综合配对指数','配对比重','两情相悦','速配点评','缘分解析','恋爱建议','注意事项','配对示例',
     '其它建议','仅供娱乐参考','数据结果仅供娱乐参考'].every(k => b1.data.replyText.indexOf(k) >= 0))

  ok('B3 性别缺省如实标注为默认（不伪装成上游数据 / 不编造）',
    b1.data.requestGender1 === '1' && b1.data.requestGender2 === '0' &&
    b1.data.genderNote.indexOf('未指定性别') >= 0 &&
    b1.data.replyText.indexOf('未指定性别') >= 0 &&
    b1.data.sources[0].note.indexOf('gender1=1') >= 0)
  server.close()

  /* ── C. 凭据双键隔离 ── */
  section('C. pluginCredentials 双键隔离（假库真跑）')
  const dbA = fakeDb()
  const uA = { uid: 'u_a', botAppId: 'APP_A' }
  const uB = { uid: 'u_b', botAppId: 'APP_B' }
  const s1 = await CREDS.save(dbA, uA, { values: { showapiAppKey: KEY } })
  const v1 = CREDS.publicView(await CREDS.read(dbA, uA), uA)
  ok('C1 保存后只回掩码，明文不出现在 publicView 任何字段',
    s1.persisted === true && v1.configured === true && v1.fields[0].mask === CREDS.maskKey(KEY) && JSON.stringify(v1).indexOf(KEY) < 0)
  const rowB = await CREDS.read(dbA, uB)
  ok('C2 双键隔离：另一账号 / 机器人读不到别人 AppKey',
    !rowB && (await CREDS.valueFor(dbA, uB, 'showapiAppKey')) === '')
  const s3 = await CREDS.save(dbA, uA, { clear: ['showapiAppKey'] })
  ok('C3 只有显式 clear 才清空', s3.cleared.indexOf('showapiAppKey') >= 0 && (await CREDS.valueFor(dbA, uA, 'showapiAppKey')) === '')

  /* ── D. 入口真跑 ── */
  section('D. horoscope-pairing-showapi 入口真跑（双星座 / 性别 / 错误码 / claim 让位 / 字段映射）')
  const d1ctx = mkCtx(pairingResponder)
  const d1 = await ENTRY.run({ query: '白羊座 配 金牛座' }, d1ctx)
  ok('D1 双星座 → 一次 POST /872-2（star1/gender1/star2/gender2 四个必填参数齐全）',
    d1.ok && d1ctx.calls.length === 1 && d1ctx.calls[0].path === PATH &&
    d1ctx.calls[0].form.star1 === 'baiyang' && d1ctx.calls[0].form.gender1 === '1' &&
    d1ctx.calls[0].form.star2 === 'jinniu' && d1ctx.calls[0].form.gender2 === '0')

  const d2ctx = mkCtx(pairingResponder)
  const d2 = await ENTRY.run({ query: '白羊男和金牛女配对' }, d2ctx)
  ok('D2 写明性别 → 按真实性别查询（男=1 / 女=0），genderNote 标注「已按你写明」',
    d2.ok && d2ctx.calls[0].form.gender1 === '1' && d2ctx.calls[0].form.gender2 === '0' &&
    d2.data.genderNote.indexOf('已按你写明的性别查询') >= 0 &&
    d2.data.replyText.indexOf('已按你写明的性别查询') >= 0)

  const d3ctx = mkCtx(pairingResponder)
  const d3 = await ENTRY.run({ query: '白羊男 配 金牛座' }, d3ctx)
  ok('D3 只给一个性别 → 另一个按相反性别默认，且如实标注「只识别到一个性别」',
    d3.ok && d3ctx.calls[0].form.gender1 === '1' && d3ctx.calls[0].form.gender2 === '0' &&
    d3.data.genderNote.indexOf('只识别到一个性别') >= 0)

  const d4ctx = mkCtx(pairingResponder)
  const d4 = await ENTRY.run({ query: '女生双鱼座 男生水瓶座' }, d4ctx)
  ok('D4 「女生…男生…」顺序识别 → gender1=0 gender2=1，星座按出现顺序',
    d4.ok && d4ctx.calls[0].form.star1 === 'shuangyu' && d4ctx.calls[0].form.star2 === 'shuiping' &&
    d4ctx.calls[0].form.gender1 === '0' && d4ctx.calls[0].form.gender2 === '1')

  const d5ctx = mkCtx(pairingResponder)
  const d5 = await ENTRY.run({ query: '处女座和天秤座' }, d5ctx)
  ok('D5 「处女座」的「女」不被误读成性别 → 走男/女默认组合，零性别误判',
    d5.ok && d5ctx.calls[0].form.star1 === 'chunv' && d5ctx.calls[0].form.star2 === 'tiancheng' &&
    d5ctx.calls[0].form.gender1 === '1' && d5ctx.calls[0].form.gender2 === '0' &&
    d5.data.genderNote.indexOf('未指定性别') >= 0)

  const d6 = await ENTRY.run({ query: '白羊座 配 金牛座' }, mkCtx(() => ({ ok: true, data: { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} } })))
  ok('D6 上游 -1004 → 逐字回 appKey err，不假装成功',
    d6.ok === false && d6.error.code === 'SHOWAPI_RES_CODE' && /appKey err/.test(d6.error.message))

  const d7 = await ENTRY.run({ query: '白羊座 配 金牛座' }, mkCtx(failResponder))
  ok('D7 上游 ret_code!=0 → 回上游 remark，不编造配对',
    d7.ok === false && d7.error.code === 'HP_FAIL' && /star1 参数不合法/.test(d7.error.message))

  const d8 = await ENTRY.run({ query: '白羊座 配 金牛座' }, { log: () => {} })
  ok('D8 缺受控 HTTP → HTTP_NOT_AVAILABLE，插件不能自行联网',
    d8.ok === false && d8.error.code === 'HTTP_NOT_AVAILABLE')

  const d9 = await ENTRY.run({ query: '' }, mkCtx(pairingResponder))
  ok('D9 指令为空 → HP_INPUT_EMPTY，绝不编造空查询',
    d9.ok === false && d9.error.code === 'HP_INPUT_EMPTY')

  const d10ctx = mkCtx(pairingResponder)
  const d10 = await ENTRY.run({ query: '白羊座配对' }, d10ctx)
  ok('D10 只给一个星座 → HP_NO_SECOND_STAR 如实提示补第二个，零外部请求、绝不瞎猜第二个星座',
    d10.ok === false && d10.error.code === 'HP_NO_SECOND_STAR' &&
    d10.error.message.indexOf('白羊座') >= 0 && d10ctx.calls.length === 0)

  const d11 = await ENTRY.run({ query: '星座配对' }, mkCtx(pairingResponder))
  ok('D11 泛说「星座配对」无具体星座 → HP_NO_STAR，零外部请求',
    d11.ok === false && d11.error.code === 'HP_NO_STAR')

  const d12 = await ENTRY.run({ query: '白羊座 配 金牛座' }, mkCtx(() => ({ ok: true, data: envelope(sparseBody()) })))
  ok('D12 上游字段全缺 → 逐项标「（上游未提供）」，不补占位值',
    d12.ok === true && d12.data.match === '（上游未提供）' &&
    d12.data.proportion === '（上游未提供）' && d12.data.predestination === '（上游未提供）' &&
    d12.data.star1 === 'baiyang' && d12.data.star2 === 'jinniu' &&
    d12.data.replyText.indexOf('仅供娱乐参考') >= 0)

  ok('D13 claim 只认双星座 / 单星座+配对词；单星座无配对词让位运势，闲聊与其它插件显式词不认领',
    ENTRY.claim('白羊座 配 金牛座') === true && ENTRY.claim('白羊男和金牛女配对') === true &&
    ENTRY.claim('狮子座速配处女座') === true && ENTRY.claim('双子座跟水瓶座合不合') === true &&
    ENTRY.claim('白羊座配对') === true && ENTRY.claim('处女座和天秤座') === true &&
    ENTRY.claim('白羊座') === false && ENTRY.claim('金牛座 明日') === false &&
    ENTRY.claim('白羊座 缘份星座') === false &&
    ENTRY.claim('你好') === false && ENTRY.claim('今天天气') === false &&
    ENTRY.claim('红烧肉') === false && ENTRY.claim('黄历') === false &&
    ENTRY.claim('科技新闻') === false && ENTRY.claim('测吉凶 13778888777') === false &&
    ENTRY.claim('静夜思') === false && ENTRY.claim('梦见蛇') === false)

  ok('D14 两个 horoscope 插件互不抢认领：单星座归运势、双星座归配对',
    FORTUNE.claim('白羊座') === true && ENTRY.claim('白羊座') === false &&
    FORTUNE.claim('白羊座 配 金牛座') === false && ENTRY.claim('白羊座 配 金牛座') === true &&
    FORTUNE.claim('白羊座 缘份星座') === true && ENTRY.claim('白羊座 缘份星座') === false)

  ok('D15 findStars 十二星座全覆盖 + 顺序去重 + 长名优先（处女座 不重复计）',
    ENTRY.findStars('白羊座 金牛座 双子座 巨蟹座 狮子座 处女座 天秤座 天蝎座 射手座 摩羯座 水瓶座 双鱼座').length === 12 &&
    JSON.stringify(ENTRY.findStars('处女座和处女')) === JSON.stringify(['chunv']) &&
    JSON.stringify(ENTRY.findStars('白羊座和金牛座')) === JSON.stringify(['baiyang','jinniu']))

  // 2026-11-16 用户要求：星座配对也要支持同星座配对（原先把已选星座从第二步排除、且禁止 A 配 A）。
  const d16ctx = mkCtx(pairingResponder)
  const d16 = await ENTRY.run({ query: '白羊座 配 白羊座' }, d16ctx)
  ok('D16 同星座配对真跑：claim 认领、star1===star2 同值发上游、四个必填参数齐全、运势插件让位',
    ENTRY.claim('白羊座 配 白羊座') === true &&
    FORTUNE.claim('白羊座 配 白羊座') === false &&
    d16.ok && d16ctx.calls.length === 1 && d16ctx.calls[0].path === PATH &&
    d16ctx.calls[0].form.star1 === 'baiyang' && d16ctx.calls[0].form.star2 === 'baiyang' &&
    d16ctx.calls[0].form.gender1 === '1' && d16ctx.calls[0].form.gender2 === '0' &&
    d16.data.starLabel1 === '白羊座' && d16.data.starLabel2 === '白羊座',
    d16ctx.calls[0] && d16ctx.calls[0].form)

  ok('D16b sameSignPairEn 只认「同一完整星座名出现 ≥2 次」，不破坏原去重语义（完整名+简称仍只算 1 个）',
    ENTRY.sameSignPairEn('白羊座 配 白羊座') === 'baiyang' &&
    ENTRY.sameSignPairEn('白羊座 和 白羊') === null &&
    ENTRY.sameSignPairEn('双鱼座 配 射手座') === null &&
    JSON.stringify(ENTRY.findStars('白羊座 配 白羊')) === JSON.stringify(['baiyang']))

  /* ── E. QQ 两级链路真跑 ── */
  section('E. QQ 两级链路真跑（真 runtime + 真插件目录 + 假库 + 桩 http）')
  const ctx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
  function eDb(disabled, withKey) { const db = fakeDb(); seedState(db, disabled); if (withKey !== false) seedCred(db, KEY); return db }
  const eOpts = stub => ({ http: stub, credentialFor: async () => KEY })
  function stubBoth() {
    const calls = []
    return { calls, requestJson: async s => {
      calls.push(s)
      const b = String(s.path) === '/872-2'
        ? pairingBody()
        : { star: 'baiyang', ret_code: 0, day: { summary_star: 4, love_star: 3, money_star: 4, work_star: 5, grxz: '水瓶座', lucky_num: '98', lucky_color: '海蓝色', general_txt: '今日整体运势顺畅。' } }
      return { ok: true, data: envelope(b), statusCode: 200, bytes: 100, ms: 12 }
    } }
  }

  const e1Http = stubBoth()
  const e1 = await BRIDGE.resolve(eDb(), '白羊座 配 金牛座', ctx, eOpts(e1Http))
  ok('E1 「白羊座 配 金牛座」在 QQ 被配对插件认领，Markdown 下发 + 娱乐声明 + AppKey 注入',
    e1.claimed === true && e1.source === 'plugin:horoscope-pairing-showapi' && e1.markdown === true &&
    e1Http.calls.length === 1 && e1Http.calls[0].path === PATH && e1Http.calls[0].appKey === KEY &&
    e1.content.indexOf('综合配对指数') >= 0 && e1.content.indexOf('缘分解析') >= 0 &&
    e1.content.indexOf('恋爱建议') >= 0 && e1.content.indexOf('仅供娱乐参考') >= 0)

  const e2Http = stubBoth()
  const e2 = await BRIDGE.resolve(eDb(), '白羊男和金牛女配对', ctx, eOpts(e2Http))
  ok('E2 「白羊男和金牛女配对」在 QQ 被认领，按写明性别真查 872-2',
    e2.claimed === true && e2.source === 'plugin:horoscope-pairing-showapi' &&
    e2Http.calls.some(c => c.path === PATH && c.form && c.form.gender1 === '1' && c.form.gender2 === '0') &&
    e2.content.indexOf('已按你写明的性别查询') >= 0)

  const e3Http = stubBoth()
  const e3 = await BRIDGE.resolve(eDb(), '白羊座', ctx, eOpts(e3Http))
  ok('E3 「白羊座」（单星座无配对词）→ 配对插件让位，运势插件接管（零 /872-2 请求）',
    e3.claimed === true && e3.source === 'plugin:horoscope-showapi' &&
    e3Http.calls.some(c => c.path === '/872-1') && e3Http.calls.every(c => c.path !== PATH))

  const e4Http = stubBoth()
  const e4 = await BRIDGE.resolve(eDb({ 'horoscope-pairing-showapi': true }), '白羊座 配 金牛座', ctx, eOpts(e4Http))
  ok('E4 停用配对插件 → 不再由它认领、也不发 /872-2 请求（停用态正确）',
    e4.source !== 'plugin:horoscope-pairing-showapi' && e4Http.calls.every(c => c.path !== PATH))

  const e5Http = stubBoth()
  const e5 = await BRIDGE.resolve(eDb({}, false), '白羊座 配 金牛座', ctx, { http: e5Http, credentialFor: async () => '' })
  ok('E5 缺 AppKey → 即便认领也被凭据注入层拦下（零 HTTP），如实回「尚未配置」',
    e5.claimed === true && e5.source === 'plugin:horoscope-pairing-showapi' && e5Http.calls.length === 0 &&
    e5.content.indexOf('尚未配置在线数据源凭据') >= 0)

  const e6Http = { calls: [], requestJson: async () => ({ ok: false, error: { code: 'HTTP_TIMEOUT', message: '上游请求超时' } }) }
  const e6 = await BRIDGE.resolve(eDb(), '白羊座 配 金牛座', ctx, eOpts(e6Http))
  ok('E6 上游超时（显式配对意图）→ claimed=true 如实回原因（含「上游请求超时」），不静默放行',
    e6.claimed === true && e6.content.indexOf('上游请求超时') >= 0)

  const e7Http = stubBoth()
  const e7 = await BRIDGE.resolve(eDb(), '你好', ctx, eOpts(e7Http))
  ok('E7 闲聊「你好」→ 不认领、零外部请求（不劫持聊天）',
    e7.claimed === false && e7Http.calls.length === 0)

  const e8Http = stubBoth()
  const e8 = await BRIDGE.resolve(eDb(), '黄历', ctx, eOpts(e8Http))
  ok('E8 其它插件显式意图「黄历」→ 由 lunar-showapi 接管，两个星座插件零请求（不抢认领）',
    e8.claimed === true && e8.source === 'plugin:lunar-showapi' &&
    e8Http.calls.every(c => c.path !== PATH && c.path !== '/872-1'))

  const e9Http = stubBoth()
  const e9 = await BRIDGE.resolve(eDb(), '白羊座 缘份星座', ctx, eOpts(e9Http))
  ok('E9 「白羊座 缘份星座」→ 归运势插件（缘份星座是 872-1 的 month.yfxz），配对插件不误抢',
    e9.claimed === true && e9.source === 'plugin:horoscope-showapi' && e9Http.calls.every(c => c.path !== PATH))

  /* ── G. 变异翻红 ── */
  section('G. 变异翻红（逐字替换后真跑到坏行为）')
  const m1 = loadMutated(replaceOnce(CODE,
    'function isPairingIntent(input) {',
    'function isPairingIntent(input) { return true; //'))
  ok('M1 变异：claim 全认领 → 翻红（「你好」本不应认领）', m1.claim('你好') === true)

  const m2 = loadMutated(replaceOnce(CODE,
    "    if (Number(env.showapi_res_code) !== 0) {",
    "    if (false && Number(env.showapi_res_code) !== 0) {"))
  const m2r = await m2.run({ query: '白羊座 配 金牛座' }, mkCtx(() => ({ ok: true, data: { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_id: 'x', showapi_res_body: pairingBody() } })))
  ok('M2 变异：忽略 -1004 → 翻红（正常应 decline 并逐字回 appKey err，变异却当成成功）', m2r.ok === true)

  const m3 = loadMutated(replaceOnce(CODE,
    "const DISCLAIMER = '星座配对内容来源于网络公开数据，官方标注「数据结果仅供娱乐参考」；配对指数与缘分解析属民俗娱乐说法，仅供娱乐参考，不构成任何婚恋、情感或决策建议，请理性看待。'",
    "const DISCLAIMER = ''"))
  const m3r = await m3.run({ query: '白羊座 配 金牛座' }, mkCtx(pairingResponder))
  ok('M3 变异：删娱乐声明 → 翻红（正常 replyText 必含 DISCLAIMER 独有句「配对指数与缘分解析属民俗娱乐说法」）',
    m3r.ok === true && m3r.data.disclaimer === '' &&
    m3r.data.replyText.indexOf('配对指数与缘分解析属民俗娱乐说法') < 0 &&
    m3r.data.replyText.indexOf('不构成任何婚恋、情感或决策建议') < 0)

  const m4 = loadMutated(replaceOnce(CODE,
    "      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线配对不可用（插件不能自行联网）', explicit)",
    "      return { ok: true, data: { schema: SCHEMA, replyText: '这是伪造的配对(无HTTP)', sources: [], disclaimer: DISCLAIMER } }"))
  const m4r = await m4.run({ query: '白羊座 配 金牛座' }, { log: () => {} })
  ok('M4 变异：缺 HTTP 编造 → 翻红（正常应 decline HTTP_NOT_AVAILABLE）', m4r.ok === true && m4r.data.replyText.indexOf('伪造') >= 0)

  const m5 = loadMutated(replaceOnce(CODE,
    "    if (stars.length < 2) {\n      return declineErr('HP_NO_SECOND_STAR'",
    "    if (false && stars.length < 2) {\n      return declineErr('HP_NO_SECOND_STAR'"))
  const m5r = await m5.run({ query: '白羊座配对' }, mkCtx(pairingResponder))
  ok('M5 变异：单星座不再拦截 → 翻红（正常应 decline HP_NO_SECOND_STAR，变异却编出第二个星座去查）',
    m5r.ok === true)

  const m6 = loadMutated(replaceOnce(CODE,
    "  const stripped = String(text || '').replace(starRegex(), ' ')",
    "  const stripped = String(text || '')"))
  const m6r = await m6.run({ query: '处女座和天秤座' }, mkCtx(pairingResponder))
  ok('M6 变异：性别解析不剔除星座名 → 翻红（「处女座」的「女」被误读成性别）',
    m6.extractGenders('处女座和天秤座').length > 0 &&
    m6r.ok === true && m6r.data.requestGender1 === '0')

  const m7 = loadMutated(replaceOnce(CODE,
    "  if (stars.length === 1 && PAIRING_WORDS.test(t)) return true\n  return false\n}",
    "  if (stars.length === 1 && PAIRING_WORDS.test(t)) return true\n  return true\n}"))
  ok('M7 变异：不再让位单星座无配对词 → 翻红（正常「白羊座」应归运势插件，变异却抢认领）',
    m7.claim('白羊座') === true && m7.claim('白羊座 缘份星座') === true)

  const m8 = loadMutated(replaceOnce(CODE,
    "|缘分解析)/i",
    "|缘份|缘分)/i"))
  ok('M8 变异：把裸「缘份 / 缘分」当配对词 → 翻红（「白羊座 缘份星座」是 872-1 的 month.yfxz，正常应让位运势）',
    ENTRY.claim('白羊座 缘份星座') === false && m8.claim('白羊座 缘份星座') === true)

  // M9：去掉同星座配对认领 → 「白羊座 配 白羊座」不被认领（同星座支持回归原缺陷）
  const m9 = loadMutated(replaceOnce(CODE,
    '  if (sameSignPairEn(t)) return true // 同星座配对：「白羊座 配 白羊座」去重后仅 1 星座，这里补认领',
    '  // 变异：不认领同星座配对'))
  ok('M9 变异：去掉同星座配对认领 → 翻红（正常「白羊座 配 白羊座」必须被配对插件认领）',
    ENTRY.claim('白羊座 配 白羊座') === true && m9.claim('白羊座 配 白羊座') === false)

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫运行异常：', e); process.exit(2) })
