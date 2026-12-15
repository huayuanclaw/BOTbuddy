'use strict'
// verify-plugin-horoscope-showapi.js
// 在线星座运势（ShowAPI 872-1）插件守卫：A 源码契约 / B 真实 HTTP 解析 872-1 /
// C 凭据双键 / D 入口真跑 / E QQ 两级链路 / G 变异翻红。
// 不靠假绿：所有行为用真模块（require 生产 pluginMessage / pluginCredentials / 插件 index.js）
// + 本机真实 HTTP server 往返 + 变异逐字替换后真跑到坏行为翻红。
const fs = require('fs')
const path = require('path')
const http = require('http')

const ROOT = path.resolve(__dirname, '..')
const PLUGIN = path.join(ROOT, 'server/plugins/horoscope-showapi')
const PLUGIN_PAIR = path.join(ROOT, 'server/plugins/horoscope-pairing-showapi')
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
  pairMf: fs.readFileSync(path.join(PLUGIN_PAIR, 'manifest.json'), 'utf8')
}

let pass = 0, fail = 0
function ok(name, cond) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// 周期切换键盘是「行数组」契约 [[{label,data}]]（QQ 内联键盘顶层是行、每行 ≤3 钮）。
// 展平成按钮列表后再校验，等价于旧守卫对「扁平按钮数组」的断言。
function flatKeys(kb) {
  if (!Array.isArray(kb)) return []
  const out = []
  for (const row of kb) {
    if (Array.isArray(row)) out.push(...row)
    else if (row && Array.isArray(row.buttons)) out.push(...row.buttons)
  }
  return out
}

// 2026-11-15 续6：结果页键盘 = 5 个周期钮（data 以「<星座名> 」开头，点一次真查一次）
// + 独立第 3 行「🔮 星座运势」返回钮（data='星座运势' 不含具体星座名，
// 由静态命令层命中 custom_command 回 12 星座选择页）+「💞 星座配对」跳转钮
// （data='星座配对' 同样不含星座名 ⇒ 两个星座插件都不认领，静态层命中配对第一步），共 3 行 7 钮。
// 分开校验：既不让返回钮被当成第 6/7 个周期钮，也不让「data 写错导致静态层死链」蒙混过关。
function checkResultKeyboard(kb, starLabel) {
  const all = flatKeys(kb)
  const periods = all.filter(b => b && b.data && String(b.data).indexOf(starLabel + ' ') === 0)
  const back = all.filter(b => b && b.data === '星座运势' && b.label === '🔮 星座运势')
  const pair = all.filter(b => b && b.data === '星座配对' && String(b.label).indexOf('星座配对') >= 0)
  const rowsOk = Array.isArray(kb) && kb.length === 3 && kb.every(r => Array.isArray(r)) &&
    kb[0].length === 3 && kb[1].length === 2 && kb[2].length === 2
  return {
    all, periods, back, pair, rowsOk,
    ok: all.length === 7 && periods.length === 5 && back.length === 1 && pair.length === 1 && rowsOk &&
      periods.every(b => b.label && b.data)
  }
}

// ── 生产模块（真实） ──
const BRIDGE = require(path.join(ROOT, 'server/src/pluginMessage'))
const CREDS = require(path.join(ROOT, 'server/src/pluginCredentials'))
const ENTRY = require(CODE_FILE)
const PAIR = require(path.join(PLUGIN_PAIR, 'index.js'))
const MENU = require(path.join(ROOT, 'server/src/data/menuCatalog.js'))
const PATH = ENTRY.PATH

// ── 假库 + 种子（与 lunar / poetry / recipe 守卫同构） ──
const KEY = 'SECRET_APPKEY_XYZ_1234'
function envelope(body, code, err) {
  return { showapi_res_code: code === undefined ? 0 : code, showapi_res_error: err === undefined ? '' : err, showapi_res_id: 'hsid_abc', showapi_res_body: body }
}
const LOREM = '整体运势顺畅，思维敏捷，创意灵感不断，适合处理创新事务；人际互动中展现独特魅力，容易获得认同与支持，建议保持开放心态。'.repeat(4)
function period(extra) {
  return Object.assign({
    summary_star: 4, love_star: 3, money_star: 4, work_star: 5,
    grxz: '水瓶座', lucky_num: '98', lucky_time: '22:00-00:00', lucky_direction: '正东方',
    lucky_color: '海蓝色', day_notice: '思维活跃，利于创意推进。',
    general_txt: LOREM, love_txt: LOREM, work_txt: LOREM, money_txt: LOREM, time: '20260911'
  }, extra || {})
}
function horoscopeBody() {
  return {
    star: 'baiyang', ret_code: 0,
    day: period(),
    tomorrow: period({ time: '20260912' }),
    week: period({ xrxz: '狮子座', lucky_day: '星期五', week_notice: '专注职场发展', health_txt: LOREM, time: '20260906-20260913' }),
    month: period({ yfxz: '双子座', xrxz: '狮子座', month_advantage: '思维清晰，创新能力极强', month_weakness: '有时过于坚持己见', time: '202609' }),
    year: { general_index: '82分', love_index: '79分', money_index: '78分', work_index: '84分',
      oneword: '2026年是水瓶座落地之年', general_txt: LOREM, love_txt: LOREM, work_txt: LOREM, money_txt: LOREM, health_txt: LOREM, time: '2026' }
  }
}
function emptyBody() { return { star: 'baiyang', ret_code: 0 } }
function sparseBody() { return { star: 'baiyang', ret_code: 0, day: {} } }
function failBody() { return { ret_code: 1, remark: 'star 参数不合法' } }

function horoscopeResponder(spec) { return { ok: true, data: envelope(horoscopeBody()), statusCode: 200, bytes: 100, ms: 12 } }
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

// ── 变异加载（horoscope index 无顶层 await） ──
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
  ok('A1 manifest.network 逐字核对官方契约：域名 / 唯一接入点 872-1 / 凭据名 / 超时 / 大小上限',
    MF.id === 'horoscope-showapi' && MF.apiVersion === 1 && MF.output.schema === 'horoscope/v1' &&
    MF.network && MF.network.enabled === true && MF.network.host === 'route.showapi.com' &&
    MF.network.allowHosts.length === 1 && MF.network.allowHosts[0] === 'route.showapi.com' &&
    MF.network.allowPaths.length === 1 && MF.network.allowPaths[0] === '/872-1' &&
    MF.network.credential === 'showapiAppKey' && MF.network.timeoutMs === 6500 &&
    MF.network.maxBytes === 524288 && MF.qq && MF.qq.enabled === true && MF.qq.claim === true)

  ok('A2 配对插件单独声明 872-2，两个 horoscope 插件不共用接入点',
    /"allowPaths": \["\/872-2"\]/.test(SRC.pairMf) && ENTRY.PATH === '/872-1' && PAIR.PATH === '/872-2')

  ok('A3 入口按官方字段真解析：POST + 表单 star/date/needXxx，并校验 showapi_res_code / ret_code',
    CODE.indexOf("method: 'POST', credential: CREDENTIAL, form }") >= 0 &&
    CODE.indexOf("const form = { star, date: mmdd() }") >= 0 &&
    CODE.indexOf("form.needTomorrow = '1'") >= 0 && CODE.indexOf("form.needWeek = '1'") >= 0 &&
    CODE.indexOf("form.needMonth = '1'") >= 0 && CODE.indexOf("form.needYear = '1'") >= 0 &&
    CODE.indexOf("Number(env.showapi_res_code) !== 0") >= 0 &&
    CODE.indexOf("String(body.ret_code || '0') !== '0'") >= 0)

  ok('A4 导出 claim / run，且 claim 是 isHoroscopeIntent（QQ 认领门控）',
    typeof ENTRY.claim === 'function' && typeof ENTRY.run === 'function' && ENTRY.claim === ENTRY.isHoroscopeIntent)

  ok('A5 不编造铁律在源码中显式声明：空输入 / 缺 HTTP / 上游错 / 未识别星座 / 双星座让位 均 declineErr 逐字回',
    CODE.indexOf("return declineErr('HS_INPUT_EMPTY'") >= 0 &&
    CODE.indexOf("return declineErr('HTTP_NOT_AVAILABLE'") >= 0 &&
    CODE.indexOf("return declineErr('SHOWAPI_RES_CODE'") >= 0 &&
    CODE.indexOf("return declineErr('HS_NO_STAR'") >= 0 &&
    CODE.indexOf("return declineErr('HS_PAIRING'") >= 0 &&
    CODE.indexOf("return declineErr('HS_FAIL'") >= 0)

  const STARS12 = [
    ['baiyang','白羊座'], ['jinniu','金牛座'], ['shuangzi','双子座'], ['juxie','巨蟹座'],
    ['shizi','狮子座'], ['chunv','处女座'], ['tiancheng','天秤座'], ['tianxie','天蝎座'],
    ['sheshou','射手座'], ['mojie','摩羯座'], ['shuiping','水瓶座'], ['shuangyu','双鱼座']
  ]
  ok('A6 十二星座英文值逐字对齐官方文档（baiyang…shuangyu），且中英互映射完整',
    Object.keys(ENTRY.STAR_TO_EN).length === 24 && Object.keys(ENTRY.EN_TO_CN).length === 12 &&
    STARS12.every(([en, cn]) =>
      ENTRY.STAR_TO_EN[cn] === en && ENTRY.STAR_TO_EN[cn.replace('座','')] === en && ENTRY.EN_TO_CN[en] === cn))

  ok('A7 共用凭据 consumer 已在 pluginCredentials.js 标注两个 horoscope 插件，且十五者并列',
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
    SRC.creds.indexOf('星座运势 872-1、星座配对 872-2') >= 0 &&
    SRC.creds.indexOf('十五者注册后默认可调用') >= 0 &&
    SRC.creds.indexOf('填一次即可十五用') >= 0)

  ok('A8 文档同步：root README 插件表含两个 horoscope 插件，且十五者共用同一份 AppKey',
    SRC.rootReadme.indexOf('horoscope-showapi') >= 0 &&
    SRC.rootReadme.indexOf('horoscope-pairing-showapi') >= 0 &&
    SRC.rootReadme.indexOf('十五者') >= 0 && SRC.rootReadme.indexOf('共用同一份') >= 0 &&
    SRC.rootReadme.indexOf('不占主菜单按钮') >= 0)

  ok('A9 README 写明合规边界：共用 AppKey / 绝不编造 / 娱乐声明 / 只声明 872-1 / 缘份星座 / 吉利颜色 / 幸运数字',
    SRC.readme.indexOf('同一份') >= 0 && SRC.readme.indexOf('绝不编造') >= 0 &&
    SRC.readme.indexOf('仅供娱乐参考') >= 0 && SRC.readme.indexOf('/872-1') >= 0 &&
    SRC.readme.indexOf('缘份星座') >= 0 && SRC.readme.indexOf('吉利颜色') >= 0 &&
    SRC.readme.indexOf('幸运数字') >= 0 && SRC.readme.indexOf('十五者都能用') >= 0)

  ok('A10 菜单：主菜单仍 15 钮（QQ 键盘上限），2 款星座靠「说出星座名」触发且共用 AppKey 十五用',
    MENU.MAIN_MENU_L1.length === 15 && MENU.mainMenuKeyboard().length === 5 &&
    MENU.mainMenuKeyboard().every(r => r.length === 3) &&
    SRC.menu.indexOf('在线内容均来自网络公开数据') >= 0 && SRC.menu.indexOf('说出星座名') >= 0 &&
    SRC.menu.indexOf('白羊座') >= 0 && SRC.menu.indexOf('15 个') >= 0)

  ok('A11 路由顺序判据：目录名排序 pairing 在 showapi 之前，且两者都排在 recipe-showapi 之前',
    ['acrostic-showapi','disease-showapi','dream-showapi','health-showapi','horoscope-pairing-showapi','horoscope-showapi',
     'hotsearch-showapi','hotwords-showapi','lunar-showapi','news-showapi','number-fortune-showapi','poetry-showapi','poison-soup-showapi','recipe-showapi','zodiac-horoscope-showapi']
      .join('|') === fs.readdirSync(path.join(ROOT, 'server/plugins')).filter(x => /-showapi$/.test(x)).sort().join('|'))

  /* ── B. 真实 HTTP 解析 872-1 ── */
  section('B. 真实 HTTP 解析 872-1（本机 server 往返 + 五周期字段逐字映射）')
  let server
  const port = await new Promise(res => {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => body += c)
      req.on('end', () => {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(envelope(horoscopeBody())))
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
  const b1 = await ENTRY.run({ query: '白羊座' }, { requestJson: realRequestJson })
  ok('B1 真实 POST /872-1 往返（缺省=今日）：day 对象逐字映射 + 数据源路径 + 其它周期不渲染',
    b1.ok && b1.data.schema === 'horoscope/v1' && b1.data.star === 'baiyang' &&
    b1.data.day.summaryStar === '4' && b1.data.day.workStar === '5' &&
    b1.data.day.noble === '水瓶座' && b1.data.day.luckyNum === '98' &&
    b1.data.day.luckyColor === '海蓝色' && b1.data.day.luckyTime === '22:00-00:00' &&
    b1.data.day.generalTxt === LOREM && b1.data.tomorrow === null && b1.data.year === null &&
    b1.data.sources[0].path === 'route.showapi.com/872-1')

  const b1all = await ENTRY.run({ query: '白羊座 明日运势 本周运势 本月运势 本年度运势' }, { requestJson: realRequestJson })
  ok('B1b 显式点齐四周期 → tomorrow/week/month/year 对象逐字映射，day 不渲染',
    b1all.ok && b1all.data.day === null &&
    b1all.data.tomorrow && b1all.data.tomorrow.generalTxt === LOREM &&
    b1all.data.week.villain === '狮子座' && b1all.data.week.luckyDay === '星期五' && b1all.data.week.healthTxt === LOREM &&
    b1all.data.month.fate === '双子座' && b1all.data.month.advantage.indexOf('思维清晰') >= 0 &&
    b1all.data.year.generalIndex === '82分' && b1all.data.year.oneword.indexOf('落地之年') >= 0)

  ok('B2 replyText 今日运势完整保留（含吉利颜色 / 幸运数字 / 娱乐声明），未超 1800，且带 5 个周期切换按钮 + 返回选星座 / 星座配对两颗跳转钮',
    b1.data.replyText.length <= 1800 &&
    ['今日运势','吉利颜色','幸运数字','仅供娱乐参考'].every(k => b1.data.replyText.indexOf(k) >= 0) &&
    b1.data.replyText.indexOf('本年度运势') < 0 &&
    checkResultKeyboard(b1.data.keyboard, '白羊座').ok)

  const backCheck = checkResultKeyboard(b1.data.keyboard, '白羊座')
  ok('B2b 返回钮：独立第 3 行两颗（换星座 / 去配对两步），data 不被两个星座插件抢认领、静态层可命中',
    backCheck.rowsOk === true && backCheck.back.length === 1 && backCheck.pair.length === 1 &&
    ENTRY.claim('星座运势') === false && PAIR.claim('星座运势') === false &&
    ENTRY.claim('星座配对') === false && PAIR.claim('星座配对') === false,
    { back: backCheck.back, pair: backCheck.pair, rowsOk: backCheck.rowsOk })

  ok('B3 单周期不截断：结构化文字字段仍是上游全文，compact 为 false（无需折叠），无「已省略 / 已折叠」',
    b1.data.compact === false && b1.data.day.generalTxt === LOREM &&
    b1.data.day.loveTxt === LOREM &&
    b1.data.replyText.indexOf('已省略') < 0 && b1.data.replyText.indexOf('已折叠') < 0 &&
    checkResultKeyboard(b1.data.keyboard, '白羊座').ok)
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
  section('D. horoscope-showapi 入口真跑（周期 / 错误码 / claim / 让位 / 字段映射）')
  const d1ctx = mkCtx(horoscopeResponder)
  const d1 = await ENTRY.run({ query: '白羊座' }, d1ctx)
  ok('D1 单星座缺省 → 默认只查今日运势（不带 needXxx 周期标记，day 恒由上游返），带 date=MMdd，并附 5 周期切换键盘 + 返回选星座按钮',
    d1.ok && d1ctx.calls.length === 1 && d1ctx.calls[0].path === PATH &&
    d1ctx.calls[0].form.star === 'baiyang' && /^\d{4}$/.test(d1ctx.calls[0].form.date) &&
    !d1ctx.calls[0].form.needTomorrow && !d1ctx.calls[0].form.needWeek &&
    !d1ctx.calls[0].form.needMonth && !d1ctx.calls[0].form.needYear &&
    d1.data.period.hasDay === true && d1.data.period.hasYear === false &&
    checkResultKeyboard(d1.data.keyboard, '白羊座').ok)

  const d2ctx = mkCtx(horoscopeResponder)
  const d2 = await ENTRY.run({ query: '金牛座 明日' }, d2ctx)
  ok('D2 「明日」→ 只请求 needTomorrow=1，不带其它周期',
    d2.ok && d2ctx.calls[0].form.star === 'jinniu' && d2ctx.calls[0].form.needTomorrow === '1' &&
    !d2ctx.calls[0].form.needWeek && !d2ctx.calls[0].form.needMonth && !d2ctx.calls[0].form.needYear &&
    d2.data.replyText.indexOf('本周运势') < 0 && d2.data.replyText.indexOf('本年度运势') < 0)

  ok('D3 周期识别覆盖：本周 / 本月 / 今年 / 缺省当日（day 恒控渲染）',
    JSON.stringify(ENTRY.needFlags('双子座 本周')) === JSON.stringify({day:false,tomorrow:false,week:true,month:false,year:false}) &&
    JSON.stringify(ENTRY.needFlags('巨蟹座 本月')) === JSON.stringify({day:false,tomorrow:false,week:false,month:true,year:false}) &&
    JSON.stringify(ENTRY.needFlags('狮子座 今年')) === JSON.stringify({day:false,tomorrow:false,week:false,month:false,year:true}) &&
    JSON.stringify(ENTRY.needFlags('白羊座')) === JSON.stringify({day:true,tomorrow:false,week:false,month:false,year:false}) &&
    JSON.stringify(ENTRY.needFlags('水瓶座 今日运势')) === JSON.stringify({day:true,tomorrow:false,week:false,month:false,year:false}) &&
    JSON.stringify(ENTRY.needFlags('双鱼座 明日运势')) === JSON.stringify({day:false,tomorrow:true,week:false,month:false,year:false}))

  const d4 = await ENTRY.run({ query: '白羊座' }, mkCtx(() => ({ ok: true, data: { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} } })))
  ok('D4 上游 -1004 → 逐字回 appKey err，不假装成功',
    d4.ok === false && d4.error.code === 'SHOWAPI_RES_CODE' && /appKey err/.test(d4.error.message))

  const d5 = await ENTRY.run({ query: '白羊座' }, mkCtx(failResponder))
  ok('D5 上游 ret_code!=0 → 回上游 remark，不编造运势',
    d5.ok === false && d5.error.code === 'HS_FAIL' && /star 参数不合法/.test(d5.error.message))

  const d6 = await ENTRY.run({ query: '白羊座' }, { log: () => {} })
  ok('D6 缺受控 HTTP → HTTP_NOT_AVAILABLE，插件不能自行联网',
    d6.ok === false && d6.error.code === 'HTTP_NOT_AVAILABLE')

  const d7 = await ENTRY.run({ query: '' }, mkCtx(horoscopeResponder))
  ok('D7 指令为空 → HS_INPUT_EMPTY，绝不编造空查询',
    d7.ok === false && d7.error.code === 'HS_INPUT_EMPTY')

  const d8 = await ENTRY.run({ query: '星座运势' }, mkCtx(horoscopeResponder))
  ok('D8 泛说「星座运势」未给具体星座 → HS_NO_STAR，零外部请求、不瞎猜',
    d8.ok === false && d8.error.code === 'HS_NO_STAR')

  const d9ctx = mkCtx(horoscopeResponder)
  const d9 = await ENTRY.run({ query: '白羊座 配 金牛座' }, d9ctx)
  ok('D9 双星座 → HS_PAIRING 让位给配对插件，零 /872-1 请求',
    d9.ok === false && d9.error.code === 'HS_PAIRING' && d9ctx.calls.length === 0)

  const d10 = await ENTRY.run({ query: '白羊座' }, mkCtx(() => ({ ok: true, data: envelope(sparseBody()) })))
  ok('D10 上游周期对象字段全缺 → 各字段逐项标「（上游未提供）」，不补占位值',
    d10.ok === true && d10.data.day && d10.data.day.summaryStar === '（上游未提供）' &&
    d10.data.day.luckyNum === '（上游未提供）' && d10.data.tomorrow === null &&
    d10.data.year === null && d10.data.replyText.indexOf('仅供娱乐参考') >= 0)
  const d10b = await ENTRY.run({ query: '白羊座' }, mkCtx(() => ({ ok: true, data: envelope(emptyBody()) })))
  ok('D10b 上游连 day 对象都没有 → 仍如实成功但零编造（周期全 null + 娱乐声明）',
    d10b.ok === true && d10b.data.day === null && d10b.data.year === null &&
    d10b.data.period.hasDay === false && d10b.data.replyText.indexOf('仅供娱乐参考') >= 0)

  ok('D11 claim 只认单个星座；双星座 / 配对词 / 闲聊 / 其它插件显式词一律让位',
    ENTRY.claim('白羊座') === true && ENTRY.claim('金牛座 明日') === true &&
    ENTRY.claim('水瓶座 今年') === true && ENTRY.claim('白羊座 缘份星座') === true &&
    ENTRY.claim('白羊座 配 金牛座') === false && ENTRY.claim('白羊座配对') === false &&
    ENTRY.claim('你好') === false && ENTRY.claim('今天天气') === false &&
    ENTRY.claim('红烧肉') === false && ENTRY.claim('黄历') === false &&
    ENTRY.claim('科技新闻') === false && ENTRY.claim('测吉凶 13778888777') === false &&
    ENTRY.claim('静夜思') === false && ENTRY.claim('高血压的症状') === false &&
    ENTRY.claim('梦见蛇') === false && ENTRY.claim('健康 睡眠') === false)

  ok('D12 findStars 十二星座全覆盖 + 顺序去重 + 长名优先（白羊座 不重复计）',
    ENTRY.findStars('白羊座 金牛座 双子座 巨蟹座 狮子座 处女座 天秤座 天蝎座 射手座 摩羯座 水瓶座 双鱼座').length === 12 &&
    JSON.stringify(ENTRY.findStars('白羊座和白羊')) === JSON.stringify(['baiyang']) &&
    JSON.stringify(ENTRY.findStars('白羊座和金牛座')) === JSON.stringify(['baiyang','jinniu']))

  ok('D13 配对插件对单星座无配对词返回 false（让位运势），本插件对双星座返回 false（让位配对），互不抢认领',
    PAIR.claim('白羊座') === false && PAIR.claim('白羊座 配 金牛座') === true &&
    ENTRY.claim('白羊座') === true && ENTRY.claim('白羊座 配 金牛座') === false)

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
        ? { ret_code: '0', remark: '查询成功！', proportion: '54:46', love: '3', married: '2', affection: '2', friendship: '2', lqxy: '3', forever: '1', match: '70分', predestination: '缘分解析内容', suggest: '恋爱建议内容', info: '其它建议', match_case: '配对示例', attention: '注意事项', review: '还蛮不错的一对', grxz1: '白羊座', grxz2: '金牛座', gender1: '男', gender2: '女', star1: 'baiyang', star2: 'jinniu' }
        : horoscopeBody()
      return { ok: true, data: envelope(b), statusCode: 200, bytes: 100, ms: 12 }
    } }
  }

  const e1Http = stubBoth()
  const e1 = await BRIDGE.resolve(eDb(), '白羊座', ctx, eOpts(e1Http))
  ok('E1 「白羊座」在 QQ 被 horoscope-showapi 认领，Markdown 下发 + 今日运势 + 娱乐声明 + AppKey 注入 + 5 周期切换键盘 + 返回选星座按钮',
    e1.claimed === true && e1.source === 'plugin:horoscope-showapi' && e1.markdown === true &&
    e1Http.calls.length === 1 && e1Http.calls[0].path === PATH && e1Http.calls[0].appKey === KEY &&
    e1.content.indexOf('今日运势') >= 0 && e1.content.indexOf('本年度运势') < 0 &&
    e1.content.indexOf('吉利颜色') >= 0 &&
    e1.content.indexOf('幸运数字') >= 0 && e1.content.indexOf('仅供娱乐参考') >= 0 &&
    checkResultKeyboard(e1.keyboard, '白羊座').ok)

  const e2Http = stubBoth()
  const e2 = await BRIDGE.resolve(eDb(), '金牛座 明日', ctx, eOpts(e2Http))
  ok('E2 「金牛座 明日」在 QQ 被认领，只按明日查 872-1',
    e2.claimed === true && e2.source === 'plugin:horoscope-showapi' &&
    e2Http.calls.some(c => c.path === PATH && c.form && c.form.needTomorrow === '1' && !c.form.needYear))

  ok('E2b 「金牛座 明日」只渲染明日运势（不含今日），并带 5 周期切换键盘 + 返回选星座按钮（仍回同一个选择页）',
    e2.content.indexOf('明日运势') >= 0 && e2.content.indexOf('今日运势') < 0 &&
    checkResultKeyboard(e2.keyboard, '金牛座').ok)

  const e3Http = stubBoth()
  const e3 = await BRIDGE.resolve(eDb(), '白羊座 配 金牛座', ctx, eOpts(e3Http))
  ok('E3 「白羊座 配 金牛座」在 QQ 被配对插件优先接管（零 /872-1 请求，改发 /872-2）',
    e3.claimed === true && e3.source === 'plugin:horoscope-pairing-showapi' &&
    e3Http.calls.some(c => c.path === '/872-2') && e3Http.calls.every(c => c.path !== PATH) &&
    e3.content.indexOf('综合配对指数') >= 0)

  const e4Http = stubBoth()
  const e4 = await BRIDGE.resolve(eDb({ 'horoscope-showapi': true }), '白羊座', ctx, eOpts(e4Http))
  ok('E4 停用 horoscope-showapi → 不再由它认领、也不发 /872-1 请求（停用态正确）',
    e4.source !== 'plugin:horoscope-showapi' && e4Http.calls.every(c => c.path !== PATH))

  const e5Http = stubBoth()
  const e5 = await BRIDGE.resolve(eDb({}, false), '白羊座', ctx, { http: e5Http, credentialFor: async () => '' })
  ok('E5 缺 AppKey → 即便认领也被凭据注入层拦下（零 HTTP），如实回「尚未配置」',
    e5.claimed === true && e5.source === 'plugin:horoscope-showapi' && e5Http.calls.length === 0 &&
    e5.content.indexOf('尚未配置在线数据源凭据') >= 0)

  const e6Http = { calls: [], requestJson: async () => ({ ok: false, error: { code: 'HTTP_TIMEOUT', message: '上游请求超时' } }) }
  const e6 = await BRIDGE.resolve(eDb(), '白羊座', ctx, eOpts(e6Http))
  ok('E6 上游超时（显式星座意图）→ claimed=true 如实回原因（含「上游请求超时」），不静默放行',
    e6.claimed === true && e6.content.indexOf('上游请求超时') >= 0)

  const e7Http = stubBoth()
  const e7 = await BRIDGE.resolve(eDb(), '你好', ctx, eOpts(e7Http))
  ok('E7 闲聊「你好」→ 不认领、零外部请求（不劫持聊天）',
    e7.claimed === false && e7Http.calls.length === 0)

  const e8Http = stubBoth()
  const e8 = await BRIDGE.resolve(eDb(), '黄历', ctx, eOpts(e8Http))
  ok('E8 其它插件显式意图「黄历」→ 由 lunar-showapi 接管，星座插件零请求（不抢认领）',
    e8.claimed === true && e8.source === 'plugin:lunar-showapi' && e8Http.calls.every(c => c.path !== PATH))

  /* ── G. 变异翻红 ── */
  section('G. 变异翻红（逐字替换后真跑到坏行为）')
  const m1 = loadMutated(replaceOnce(CODE,
    'function isHoroscopeIntent(input) {',
    'function isHoroscopeIntent(input) { return true; //'))
  ok('M1 变异：claim 全认领 → 翻红（「今天天气」本不应认领）', m1.claim('今天天气') === true)

  const m2 = loadMutated(replaceOnce(CODE,
    "    if (Number(env.showapi_res_code) !== 0) {",
    "    if (false && Number(env.showapi_res_code) !== 0) {"))
  const m2r = await m2.run({ query: '白羊座' }, mkCtx(() => ({ ok: true, data: { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_id: 'x', showapi_res_body: horoscopeBody() } })))
  ok('M2 变异：忽略 -1004 → 翻红（正常应 decline 并逐字回 appKey err，变异却当成成功）', m2r.ok === true)

  const m3 = loadMutated(replaceOnce(CODE,
    "const DISCLAIMER = '星座运势内容来源于网络公开数据，属民俗娱乐分析，仅供娱乐参考，不构成任何决策、婚恋、投资或商业建议，请理性看待。'",
    "const DISCLAIMER = ''"))
  const m3r = await m3.run({ query: '白羊座' }, mkCtx(horoscopeResponder))
  ok('M3 变异：删娱乐声明 → 翻红（正常 replyText 必含 DISCLAIMER 独有句「属民俗娱乐分析」）',
    m3r.ok === true && m3r.data.disclaimer.indexOf('属民俗娱乐分析') < 0 && m3r.data.replyText.indexOf('属民俗娱乐分析') < 0)

  const m4 = loadMutated(replaceOnce(CODE,
    "      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线运势不可用（插件不能自行联网）', explicit)",
    "      return { ok: true, data: { schema: SCHEMA, replyText: '这是伪造的运势(无HTTP)', sources: [], disclaimer: DISCLAIMER } }"))
  const m4r = await m4.run({ query: '白羊座' }, { log: () => {} })
  ok('M4 变异：缺 HTTP 编造 → 翻红（正常应 decline HTTP_NOT_AVAILABLE）', m4r.ok === true && m4r.data.replyText.indexOf('伪造') >= 0)

  const m5 = loadMutated(replaceOnce(CODE,
    "    if (stars.length >= 2) {\n      return declineErr('HS_PAIRING'",
    "    if (false && stars.length >= 2) {\n      return declineErr('HS_PAIRING'"))
  const m5r = await m5.run({ query: '白羊座 配 金牛座' }, mkCtx(horoscopeResponder))
  ok('M5 变异：双星座不再让位 → 翻红（正常应 decline HS_PAIRING 交给配对插件）', m5r.ok === true)

  const m6 = loadMutated(replaceOnce(CODE,
    "out.push('缘份 ' + p.fate)",
    "out.push('')"))
  const m6r = await m6.run({ query: '白羊座 今日运势 明日运势 本周运势 本月运势 本年度运势' }, mkCtx(horoscopeResponder))
  ok('M6 变异：丢掉「缘份星座」短字段 → 翻红（正常多周期回复必含「缘份」，变异后消失）',
    m6r.ok === true && m6r.data.replyText.indexOf('缘份') < 0)

  const m7 = loadMutated(replaceOnce(CODE,
    "  if (text.length > 1600) {",
    "  if (false && text.length > 1600) {"))
  const m7r = await m7.run({ query: '白羊座 今日运势 明日运势 本周运势 本月运势 本年度运势' }, mkCtx(horoscopeResponder))
  ok('M7 变异：关掉超长降级 → 翻红（正常应 compact 且 replyText<=1800，变异会超出主程序硬截断）',
    m7r.ok === true && m7r.data.compact === false && m7r.data.replyText.length > 1800)

  // 2026-11-15 续6 / 2026-11-16：锁死「返回选星座 + 星座配对」两颗跳转钮，
  // 丢了 / data 写错 / 塞回周期行都必须翻红。
  const m8 = loadMutated(replaceOnce(CODE,
    "    { label: '💞 星座配对', data: '星座配对' }",
    "    // 变异：丢掉星座配对按钮"))
  ok('M8 变异：丢掉星座配对跳转钮 → 3 行 7 钮契约翻红',
    checkResultKeyboard(m8.periodKeyboard('白羊座'), '白羊座').ok === false)

  const m9 = loadMutated(replaceOnce(CODE,
    "{ label: '🔮 星座运势', data: '星座运势' }",
    "{ label: '🔮 星座运势', data: '星座运势X' }"))
  ok('M9 变异：返回按钮 data 写错 → 静态命令层死链翻红',
    checkResultKeyboard(m9.periodKeyboard('白羊座'), '白羊座').ok === false)

  const m10 = loadMutated(replaceOnce(CODE,
    "  rows.push([\n    { label: '🔮 星座运势', data: '星座运势' },\n    { label: '💞 星座配对', data: '星座配对' }\n  ])",
    "  rows[1].push({ label: '🔮 星座运势', data: '星座运势' }, { label: '💞 星座配对', data: '星座配对' })"))
  ok('M10 变异：把返回钮塞进周期行 → 独立末行契约翻红',
    checkResultKeyboard(m10.periodKeyboard('白羊座'), '白羊座').ok === false)

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫运行异常：', e); process.exit(2) })
