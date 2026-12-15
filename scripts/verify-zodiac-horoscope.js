#!/usr/bin/env node
'use strict'
// 守卫：生肖运势（ShowAPI 2219-1）+ 一级备用组件 + 二~四级菜单树 + QQ 接入 + 共享 AppKey。
//
// 铁律：真跑 > 正则；async 必 await 后再汇总退出；变异锚点逐字唯一且必须真的翻红；
//       缺凭据 / 上游失败 / 0 结果 / 缺生肖一律 fail-closed，绝不编造运势；
//       官方 3 个业务参数（sx / needTomorrow / needMonth）全部 in:query，
//       绝不臆造 topic / type / dimension 参数，绝不把参数误放 POST 表单体。
//
// 分层：
//   A 源码契约：manifest / 官方 3 参数 in:query / 字段映射 / 共享 AppKey / 不臆造 / 五部件 / 接入面
//   B 纯函数真跑：parseQuery / claim / 官方拼音枚举 / spec 菜单树层级与键盘零死链
//   C 插件 run 真跑：官方返回样例三周期、query 逐字、form 恒空、各级错误、0 结果不编造
//   D 命令库 action 真跑：备用播种 / ensureChildren 三道门控 / 启用-收回-再启用 / QQ 主菜单
//   E QQ 端到端：L1 → L2 → L3 → L4 → 真调按钮 → 插件认领 → 真跑；
//     v2 主链路（12 生肖直连 → 结果页换周期 / 返回换生肖）也在这一段
//   F 变异翻红（11 组，含 v2 的返回钮 / 返回口令 / 旧行升级三组）
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-zodiac-horoscope.js
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')

const P = {
  manifest: 'server/plugins/zodiac-horoscope-showapi/manifest.json',
  index: 'server/plugins/zodiac-horoscope-showapi/index.js',
  readme: 'server/plugins/zodiac-horoscope-showapi/README.md',
  notes: 'server/plugins/zodiac-horoscope-showapi/data/notes.json',
  placeholder: 'server/plugins/zodiac-horoscope-showapi/assets/placeholder.svg',
  recipeMf: 'server/plugins/recipe-showapi/manifest.json',
  newsMf: 'server/plugins/news-showapi/manifest.json',
  poetryMf: 'server/plugins/poetry-showapi/manifest.json',
  acrosticMf: 'server/plugins/acrostic-showapi/manifest.json',
  poisonMf: 'server/plugins/poison-soup-showapi/manifest.json',
  lunarIndex: 'server/plugins/lunar-showapi/index.js',
  creds: 'server/src/pluginCredentials.js',
  cmds: 'server/src/actions/commands.js',
  reply: 'server/src/replyCatalog.js',
  module: 'server/src/data/zodiacModule.js',
  menu: 'server/src/data/menuCatalog.js',
  hsGuard: 'scripts/verify-plugin-horoscope-showapi.js',
  hpGuard: 'scripts/verify-plugin-horoscope-pairing-showapi.js'
}
const R = k => fs.readFileSync(path.join(ROOT, P[k]), 'utf8').replace(/\r\n/g, '\n')
const SRC = {}
for (const k of Object.keys(P)) SRC[k] = R(k)

let pass = 0, fail = 0, mutations = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 340))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function has(s, t) { return String(s).indexOf(t) >= 0 }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

// new Function 真加载模块：相对依赖按真实路径解析，extra 可逐项打桩（变异真跑）。
function compile(src, file, overrides) {
  const mod = { exports: {} }
  const req = id => {
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id]
    return id.charAt(0) === '.' ? require(path.resolve(path.dirname(file), id)) : require(id)
  }
  new Function('require', 'module', 'exports', '__filename', '__dirname', src)(
    req, mod, mod.exports, file, path.dirname(file))
  return mod.exports
}
function loadCmds(src, overrides) {
  const handlers = {}
  const baseDir = path.join(ROOT, 'server/src/actions')
  const req = id => {
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id]
    return id.charAt(0) === '.' ? require(path.resolve(baseDir, id)) : require(id)
  }
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', src)(
    req, mod, mod.exports, path.join(baseDir, 'commands.js'), baseDir)
  mod.exports.regAll((name, fn) => { handlers[name] = fn })
  return handlers
}

// ── mock coll（与 verify-poison-chicken-soup / verify-acrostic-poem 同口径）──
function matchDoc(d, q) {
  if (!q || typeof q !== 'object') return true
  for (const k in q) {
    if (Object.prototype.hasOwnProperty.call(q, k)) {
      if (String(d[k]) !== String(q[k])) return false
    }
  }
  return true
}
function makeStore() {
  const data = {}
  const col = name => {
    const arr = (data[name] = data[name] || [])
    return {
      insertOne(doc) { const d = Object.assign({ _id: 'id' + Math.random().toString(36).slice(2) }, doc); arr.push(d); return { insertedId: d._id } },
      findOne(q) { return arr.find(d => matchDoc(d, q)) || null },
      find(q) { const r = arr.filter(d => matchDoc(d, q)); return { toArray: async () => r.map(x => x) } },
      updateOne(q, upd, opts) {
        const idx = arr.findIndex(d => matchDoc(d, q))
        if (idx < 0) {
          if (opts && opts.upsert) { arr.push(Object.assign({}, q, (upd && upd.$set) || {})); return { matchedCount: 0 } }
          return { matchedCount: 0 }
        }
        if (upd && upd.$set) Object.assign(arr[idx], upd.$set)
        return { matchedCount: 1 }
      },
      updateMany(q, upd) { let n = 0; for (const d of arr) if (matchDoc(d, q)) { if (upd && upd.$set) Object.assign(d, upd.$set); n++ } return { matchedCount: n } },
      deleteOne(q) { const i = arr.findIndex(d => matchDoc(d, q)); if (i >= 0) arr.splice(i, 1); return { deletedCount: i >= 0 ? 1 : 0 } },
      deleteMany(q) { const b = arr.length; for (let i = arr.length - 1; i >= 0; i--) if (matchDoc(arr[i], q)) arr.splice(i, 1); return { deletedCount: b - arr.length } }
    }
  }
  return { col, data }
}
function dbOf(data) {
  return {
    collection(name) {
      const arr = (data[name] = data[name] || [])
      return {
        findOne: async q => arr.find(d => matchDoc(d, q)) || null,
        find: q => ({ toArray: async () => arr.filter(d => matchDoc(d, q)).slice() }),
        insertOne: async d => { arr.push(Object.assign({}, d)); return { insertedId: 'x' } },
        updateOne: async () => ({ matchedCount: 0 }),
        deleteOne: async () => ({ deletedCount: 0 })
      }
    }
  }
}
function kbRows(kb) {
  const rows = (kb && kb.content && Array.isArray(kb.content.rows))
    ? kb.content.rows
    : (Array.isArray(kb) ? kb : [])
  return rows.map(r => (r.buttons || (Array.isArray(r) ? r : [])).map(b => ({
    label: String((b.render_data && b.render_data.label) || b.label || ''),
    data: String((b.action && b.action.data) || b.data || ''),
    enter: b.action ? b.action.enter !== false : b.enter !== false
  })))
}
function flatKb(kb) { return kbRows(kb).reduce((a, r) => a.concat(r), []) }

const SCOPE = { ownerUserId: 'u_zod', botAppId: 'bot_zod' }
const USER = { uid: 'u_zod', botAppId: 'bot_zod' }

const ENTRY = require(path.join(ROOT, P.index))
const ZOD = require(path.join(ROOT, P.module))
const KB = require(path.join(ROOT, 'server/src/keyboard'))
const MENU = require(path.join(ROOT, P.menu))
const RC = require(path.join(ROOT, P.reply))
const MF = JSON.parse(SRC.manifest)
const RECIPE_MF = JSON.parse(SRC.recipeMf)
const NEWS_MF = JSON.parse(SRC.newsMf)
const POETRY_MF = JSON.parse(SRC.poetryMf)
const ACROSTIC_MF = JSON.parse(SRC.acrosticMf)
const POISON_MF = JSON.parse(SRC.poisonMf)
const CREDS = require(path.join(ROOT, P.creds))

// 官方 2219-1 返回样例（逐字取自 https://www.showapi.com/apis/zodiac-horoscope-2219）
const BODY = {
  ret_code: 0, remark: '查询成功！', shenxiao: '申猴', sx: 'hou',
  tomorrow: {
    love_txt: '今天的你容易在感情上受到打击', time: '20200205', money_txt: '财运方面下降',
    career_txt: '工作上运势下降', money_star: 3, career_star: 2, love_star: 1
  },
  month: {
    love_txt: '本月生肖猴逢天喜星入命', health_txt: '身体健康',
    advice_txt: '与其临渊羡鱼，不如退而织网!', time: '202002', money_txt: '本月逢官印相生',
    career_txt: '本月事业上逢官印相生', total_txt: '前5日行木火运，主运气呈上升势头',
    summary_txt: '小有机遇，尚须去争。'
  },
  showapi_fee_code: 0,
  day: {
    love_txt: '在感情方面没有太多的变化，', time: '20200204', money_txt: '今天的财运不错',
    lucky_noble: '属鼠的人', career_txt: '在工作中今天很有耐心', lucky_jewelry: '蓝宝石',
    money_star: 3, lucky_color: '浅蓝色', lucky_num: '1', career_star: 4,
    love_star: 2, lucky_direction: '正东方向'
  }
}
const OFFICIAL = {
  showapi_res_code: 0, showapi_res_error: '',
  showapi_res_id: 'cacbb4186b3a4d93ab9dbda5e3298673',
  showapi_res_body: BODY
}
function envelope(body, code, err) {
  return { showapi_res_code: code === undefined ? 0 : code, showapi_res_error: err === undefined ? '' : err, showapi_res_body: body }
}
function ctxOf(responder) {
  const calls = []
  return { calls, log: () => {}, requestJson: async spec => { calls.push(spec); return responder(spec) } }
}
const okResponder = data => () => ({ ok: true, data, statusCode: 200, bytes: 100, ms: 12 })

// 官方 OpenAPI 3.0 的 sx 枚举（逐字）
const OFFICIAL_SX = ['shu', 'niu', 'hu', 'tu', 'long', 'she', 'ma', 'yang', 'hou', 'ji', 'gou', 'zhu']
// 官方 showapi_res_body.{day,tomorrow,month}.properties 字段名（逐字，按 YAML 顺序）
const OFFICIAL_FIELDS = {
  day: ['time', 'love_txt', 'love_star', 'career_txt', 'career_star', 'money_txt', 'money_star',
    'lucky_noble', 'lucky_jewelry', 'lucky_color', 'lucky_num', 'lucky_direction'],
  tomorrow: ['time', 'love_txt', 'love_star', 'career_txt', 'career_star', 'money_txt', 'money_star'],
  month: ['time', 'total_txt', 'summary_txt', 'love_txt', 'career_txt', 'money_txt', 'health_txt', 'advice_txt']
}

/* ═════════════ A. 源码契约 ═════════════ */
function runA() {
  section('A. 源码契约（官方 3 参数 in:query / 字段映射 / 共享 AppKey / 不臆造 / 五部件 / 接入面）')

  ok('A1 manifest 逐字核对 ShowAPI 2219-1：单接入点 / 域名白名单 / 凭据名 / 官方 15s 超时 / sx 必填',
    MF.id === 'zodiac-horoscope-showapi' && MF.apiVersion === 1 &&
    MF.output.schema === 'zodiac-horoscope/v1' &&
    MF.network && MF.network.enabled === true && MF.network.host === 'route.showapi.com' &&
    MF.network.allowHosts.length === 1 && MF.network.allowHosts[0] === 'route.showapi.com' &&
    MF.network.allowPaths.length === 1 && MF.network.allowPaths[0] === '/2219-1' &&
    MF.network.credential === 'showapiAppKey' && MF.network.timeoutMs === 15000 &&
    MF.input.required === true && MF.qq && MF.qq.claim === true, MF.network)

  ok('A2 与菜谱 / 新闻 / 诗词 / 藏头诗 / 毒鸡汤共用同一 showapiAppKey，CREDENTIALS 仍只有 1 项',
    RECIPE_MF.network.credential === 'showapiAppKey' && NEWS_MF.network.credential === 'showapiAppKey' &&
    POETRY_MF.network.credential === 'showapiAppKey' && ACROSTIC_MF.network.credential === 'showapiAppKey' &&
    POISON_MF.network.credential === 'showapiAppKey' && MF.network.credential === 'showapiAppKey' &&
    CREDS.CREDENTIALS.length === 1 && CREDS.CREDENTIALS[0].key === 'showapiAppKey' &&
    CREDS.ALL_KEYS.length === 1 && has(SRC.creds, 'zodiac-horoscope-showapi') &&
    has(SRC.creds, '未新增任何凭据字段或服务卡'))

  ok('A3 官方 3 参数全部 in:query 逐字落地：officialQuery 只产 sx / needTomorrow / needMonth，form 恒空',
    has(SRC.manifest, '三个业务参数全部 in:query') &&
    has(SRC.index, 'query: officialQuery(p), form: {}') &&
    has(SRC.index, "const q = { sx: p.sx }") &&
    has(SRC.index, "q.needTomorrow = '1'") && has(SRC.index, "q.needMonth = '1'") &&
    !has(SRC.index, 'form: { sx') && !has(SRC.index, 'form: { needTomorrow'))

  ok('A4 与 lunar-showapi 的 ymd in:query 修复先例同口径，源码显式写明该约束',
    has(SRC.index, 'in: query') && has(SRC.index, 'lunar-showapi') &&
    has(SRC.lunarIndex, 'query: { ymd }') && has(SRC.lunarIndex, 'form: {}'))

  ok('A5 官方 sx 12 拼音枚举逐字写入 manifest / notes / 插件常量',
    has(SRC.manifest, 'shu/niu/hu/tu/long/she/ma/yang/hou/ji/gou/zhu') &&
    JSON.parse(SRC.notes).official.sxValues.join(',') === OFFICIAL_SX.join(',') &&
    ENTRY.ZODIACS.map(z => z.pinyin).join(',') === OFFICIAL_SX.join(',') &&
    ZOD.ZODIAC_GROUPS.reduce((a, g) => a.concat(g.items.map(i => i.sx)), []).join(',') === OFFICIAL_SX.join(','))

  ok('A6 返回体字段映射逐字取自官方 YAML：day 12 / tomorrow 7 / month 8，零自造字段',
    Object.keys(ENTRY.FIELD_MAPS).join(',') === 'day,tomorrow,month' &&
    ['day', 'tomorrow', 'month'].every(k =>
      ENTRY.FIELD_MAPS[k].map(f => f[0]).join(',') === OFFICIAL_FIELDS[k].join(',')) &&
    has(SRC.manifest, 'lucky_noble') && has(SRC.manifest, 'advice_txt') &&
    has(SRC.manifest, 'total_txt') && has(SRC.readme, 'lucky_direction'))

  ok('A7 不臆造：桃花事业财运是返回字段、不支持按维度筛选、不内置语料、更新频率逐字',
    has(SRC.readme, '不是请求参数') && has(SRC.readme, '不支持按维度筛选') &&
    has(SRC.readme, '不内置任何运势语料') && has(SRC.readme, '每两小时更新12生肖最新运势') &&
    has(SRC.manifest, '绝不传文档外参数') && has(SRC.module, '不是请求参数') &&
    JSON.parse(SRC.notes).builtinReadings.length === 0 &&
    JSON.parse(SRC.notes).official.updateFrequency === '每两小时更新12生肖最新运势')

  ok('A8 五部件齐备 + 运行时扫描为 ready',
    fs.existsSync(path.join(ROOT, P.readme)) && fs.existsSync(path.join(ROOT, P.notes)) &&
    fs.existsSync(path.join(ROOT, P.placeholder)) &&
    require(path.join(ROOT, 'server/src/pluginRuntime')).inspectPlugin(null, 'zodiac-horoscope-showapi').state === 'ready')

  ok('A9 接入面齐备：commands.js 加载真源 + 自愈 + 一级模板库种子，replyCatalog.js 顶层过滤 + 半生成态兜底',
    has(SRC.cmds, "const zodiac = require('../data/zodiacModule')") &&
    has(SRC.cmds, 'await zodiac.ensureChildren(coll, s)') &&
    has(SRC.cmds, '/* ZODIAC_SEED_START */') && has(SRC.cmds, '/* ZODIAC_SEED_END */') &&
    has(SRC.reply, "const zodiac = require('./data/zodiacModule')") &&
    has(SRC.reply, 'zodiac.STANDBY_ID ? zodiac.isTopLevel') &&
    has(SRC.reply, 'zodiac.spec.commands.filter(zodiac.isTopLevel)'))

  ok('A10 顶层过滤按 STANDBY_ID 分派三个 20 行模块，星座等其它用户模块不受影响',
    has(SRC.reply, 'acrostic.STANDBY_ID ? acrostic.isTopLevel') &&
    has(SRC.reply, 'poisonSoup.STANDBY_ID ? poisonSoup.isTopLevel') &&
    has(SRC.reply, 'zodiac.STANDBY_ID ? zodiac.isTopLevel') &&
    has(SRC.reply, '其它用户模块（含星座）行为一字不变'))

  const dirs = fs.readdirSync(path.join(ROOT, 'server/plugins')).filter(x => /-showapi$/.test(x)).sort()
  ok('A11 两个星座守卫的硬编码插件目录清单已同步新增，且排序真值一致（15 个，zodiac 排最后；hotwords 排在 hotsearch 之后不抢认领）',
    has(SRC.hsGuard, "'zodiac-horoscope-showapi'") && has(SRC.hpGuard, "'zodiac-horoscope-showapi'") &&
    has(SRC.hsGuard, "'hotwords-showapi'") && has(SRC.hpGuard, "'hotwords-showapi'") &&
    dirs.length === 15 && dirs[dirs.length - 1] === 'zodiac-horoscope-showapi' &&
    dirs.indexOf('hotsearch-showapi') < dirs.indexOf('hotwords-showapi') &&
    dirs.indexOf('recipe-showapi') < dirs.indexOf('zodiac-horoscope-showapi'), dirs)
}

/* ═════════════ B. 纯函数真跑 ═════════════ */
function runB() {
  section('B. parseQuery / claim / 官方枚举 / 二~四级菜单树真跑')
  const cases = [
    ['生肖运势 鼠 今日', 'shu', '鼠', 'day'],
    ['生肖运势 牛 明日', 'niu', '牛', 'tomorrow'],
    ['生肖运势 虎 本月', 'hu', '虎', 'month'],
    ['生肖运势 兔', 'tu', '兔', 'day'],
    ['生肖 龙 今日', 'long', '龙', 'day'],
    ['属相 蛇 明日', 'she', '蛇', 'tomorrow'],
    ['属相运势 马 本月', 'ma', '马', 'month'],
    ['生肖运势 羊 今天', 'yang', '羊', 'day'],
    ['生肖运势 猴 明天', 'hou', '猴', 'tomorrow'],
    ['生肖运势 鸡 这个月', 'ji', '鸡', 'month'],
    ['生肖运势 狗', 'gou', '狗', 'day'],
    ['生肖运势 猪 今日', 'zhu', '猪', 'day'],
    ['生肖运势 hou 本月', 'hou', '猴', 'month'],
    ['生肖运势 shu 明日', 'shu', '鼠', 'tomorrow']
  ]
  ok('B1 14 组触发词（12 生肖中文 + 拼音 + 三种周期）→ sx / cn / period 逐字正确',
    cases.every(([t, sx, cn, period]) => {
      const p = ENTRY.parseQuery(t)
      return !p.error && p.sx === sx && p.cn === cn && p.period === period && p.explicit === true
    }), cases.map(([t]) => [t, ENTRY.parseQuery(t)]))

  ok('B2 官方 3 参数逐字：今日只 sx，明日 +needTomorrow=1，本月 +needMonth=1，永不同时出现两个可选参数',
    ENTRY.officialQuery(ENTRY.parseQuery('生肖运势 鼠 今日')).sx === 'shu' &&
    Object.keys(ENTRY.officialQuery(ENTRY.parseQuery('生肖运势 鼠 今日'))).join(',') === 'sx' &&
    ENTRY.officialQuery(ENTRY.parseQuery('生肖运势 鼠 明日')).needTomorrow === '1' &&
    ENTRY.officialQuery(ENTRY.parseQuery('生肖运势 鼠 明日')).needMonth === undefined &&
    ENTRY.officialQuery(ENTRY.parseQuery('生肖运势 鼠 本月')).needMonth === '1' &&
    ENTRY.officialQuery(ENTRY.parseQuery('生肖运势 鼠 本月')).needTomorrow === undefined)

  ok('B3 空输入 explicit:false 不参与 QQ 认领；「生肖运势」不给生肖 → 零 sx（引导，不消耗额度）',
    (() => { const p = ENTRY.parseQuery(''); return !p.error && p.explicit === false && p.sx === '' })() &&
    ENTRY.claim('') === false &&
    (() => { const p = ENTRY.parseQuery('生肖运势'); return p.explicit === true && p.sx === '' })())

  const noise = ['你好', '今天天气不错', '再来一句', '鸡汤', '菜谱 红烧肉', '新闻 今天',
    '白羊座', '星座运势', '毒鸡汤 职场', '反鸡汤', '查黄历 2026-02-11', '查吉时 明天',
    '吉神凶煞 20260211', '一日全览 2026-02-11', '静夜思', '李白', '高血压的症状',
    '生肖运势 白羊座', '生肖运势 星座', '生肖运势 黄历', ZOD.MODULE_NAME, '🐲 生肖运势馆', '']
  ok('B4 claim 零劫持：闲聊 / 12 星座 / 黄历 / 诗词 / 疾病 / 毒鸡汤 / 一级模块名全让位',
    cases.every(([t]) => ENTRY.claim(t) === true) && noise.every(t => ENTRY.claim(t) === false),
    { good: cases.filter(([t]) => ENTRY.claim(t) !== true), bad: noise.filter(t => ENTRY.claim(t) === true) })

  ok('B5 超长指令 / 非意图文本拒绝，均不消耗 API 额度',
    ENTRY.parseQuery('生肖运势 ' + '很长的词'.repeat(12)).error === 'ZODIAC_INPUT_TOO_LONG' &&
    ENTRY.parseQuery('随便聊点什么').error === 'ZODIAC_NO_INTENT')

  const cs = ZOD.spec.commands
  const by = {}
  for (const c of cs) by[c.name] = c
  function lvl(n, seen) {
    seen = seen || new Set()
    const c = by[n]
    if (!c || seen.has(n)) return 2
    seen.add(n)
    return c.parent ? Math.min(4, lvl(c.parent, seen) + 1) : 2
  }
  const dist = { 2: 0, 3: 0, 4: 0 }
  for (const c of cs) dist[lvl(c.name)]++
  ok('B6 菜单树真有二级 / 三级 / 四级三层（4 / 4 / 12 行，共 20 行）',
    cs.length === 20 && dist[2] === 4 && dist[3] === 4 && dist[4] === 12, dist)

  ok('B7 行 name 全局唯一、data === name（目录按钮点击可命中同名 custom_command）',
    new Set(cs.map(c => c.name)).size === cs.length && cs.every(c => c.data === c.name))

  const dead = []
  const callBtns = []
  for (const c of cs) {
    for (const row of (c.keyboard || [])) {
      for (const b of row) {
        if (by[b.data] || b.data === ZOD.MODULE_NAME) continue
        if (ENTRY.claim(b.data) === true) { callBtns.push([c.name, b.data]); continue }
        dead.push(c.name + '→' + b.data)
      }
    }
  }
  ok('B8 所有键盘按钮零死链：要么指向下一层真实行 / 返回子菜单，要么能被插件真认领',
    dead.length === 0, dead)

  ok('B9 全部 54 个真调按钮都能被插件认领（L2 挑选生肖 12 个 + L2 两页各 3 个 + L4 十二生肖各 3 个）',
    callBtns.length === 54 && callBtns.every(([, d]) => ENTRY.claim(d) === true), callBtns.length)

  ok('B10 每个 L4 生肖页都给齐今日 / 明日 / 本月三个真调按钮，且正文已净化（不再显示拼音参数）',
    ZOD.ZODIAC_GROUPS.every(g => g.items.every(it => {
      const c = by[g.name + '·' + it.cn]
      if (!c) return false
      const ds = flatKb(c.keyboard).map(b => b.data)
      return !has(c.reply, 'sx=') && !has(c.reply, 'query') &&
        ds.indexOf('生肖运势 ' + it.cn + ' 今日') >= 0 &&
        ds.indexOf('生肖运势 ' + it.cn + ' 明日') >= 0 &&
        ds.indexOf('生肖运势 ' + it.cn + ' 本月') >= 0
    })))

  ok('B10b L2「挑选生肖」直接给 12 个生肖按钮（4 行 × 3）+ 末行返回，共 5 行 13 钮',
    (() => {
      const kb = by['挑选生肖'].keyboard
      if (!Array.isArray(kb) || kb.length !== 5 || !kb.every(r => r.length <= 3)) return false
      const bs = flatKb(kb)
      if (bs.length !== 13) return false
      const direct = bs.slice(0, 12)
      return direct.every(b => ENTRY.claim(b.data) === true) &&
        direct.map(b => b.data).join('|') === ZOD.ZODIAC_GROUPS
          .reduce((a, g) => a.concat(g.items.map(i => '生肖运势 ' + i.cn + ' 今日')), []).join('|') &&
        bs[12].data === ZOD.MODULE_NAME &&
        ['鼠牛虎', '兔龙蛇', '马羊猴', '鸡狗猪'].every(n => !bs.some(b => b.data === n))
    })(), flatKb(by['挑选生肖'].keyboard).map(b => b.data))

  ok('B10c 展示净化：所有 20 行 reply 与 HELP_TEXT 都不含接口编号 / 拼音参数 / 英文字段 / 反引号代码',
    cs.every(c => !has(c.reply, 'sx=') && !has(c.reply, 'needTomorrow') &&
      !has(c.reply, 'needMonth') && !has(c.reply, 'showapi_res_body') &&
      !has(c.reply, '`') && !has(c.reply, '2219-1') && !has(c.reply, 'query 参数')) &&
    !has(ZOD.HELP_TEXT, '`') && !has(ZOD.HELP_TEXT, '2219-1') &&
    !has(ZOD.HELP_TEXT, 'appKey') && !has(ZOD.HELP_TEXT, 'showapi_res_body'))

  ok('B11 键盘全部 ≤5 行 / 每行 ≤3 列（QQ 官方上限内）',
    cs.every(c => !c.keyboard || (c.keyboard.length <= 5 && c.keyboard.every(r => r.length <= 3))))

  ok('B12 一级备用组件标识 / 显示名 / 图标 / 播种标记稳定，且刻意不叫裸「生肖运势」',
    ZOD.STANDBY_ID === 'menu_zodiac_horoscope' && ZOD.spec.name === '🐲 生肖运势馆' &&
    ZOD.spec.icon === '🐲' && ZOD.SEEDED_TYPE === 'zodiac_horoscope_children_seeded' &&
    ZOD.spec.name !== '生肖运势' && ZOD.spec.commands.filter(ZOD.isTopLevel).length === 4)

  ok('B13 每一级页面都写明不按维度筛选 / 不是请求参数 / 不内置不本地生成的诚实边界',
    has(ZOD.HONEST_NOTE, '不是请求参数') && has(ZOD.HONEST_NOTE, '不支持按主题或按维度筛选') &&
    has(ZOD.HELP_TEXT, '每两小时更新12生肖最新运势') &&
    has(ZOD.HELP_TEXT, '绝不默认猜一个生肖') &&
    cs.every(c => has(c.reply, '不是请求参数')))

  ok('B14 官方 FIELD_MAPS 字段逐字映射真跑：day 12 / tomorrow 7 / month 8，未识别字段进 extra',
    ['day', 'tomorrow', 'month'].every(k => {
      const m = ENTRY.mapSection(BODY[k], k)
      return m.fields.map(f => f.key).join(',') === OFFICIAL_FIELDS[k].join(',') && m.extra.length === 0
    }) &&
    ENTRY.mapSection({ love_txt: '测试', upstream_new_key: '上游新字段原文' }, 'day').extra[0].key === 'upstream_new_key')

  // ── v2：结果页「三周期 + 返回挑选生肖」键盘（2026-11-15）──
  const rk = ENTRY.resultKeyboard(ENTRY.parseQuery('生肖运势 猴 今日'))
  const rkBs = flatKb(rk)
  ok('B15 resultKeyboard 真跑：2 行 4 钮的行数组，标签与三个周期 query 逐字正确',
    Array.isArray(rk) && rk.length === 2 && rk.every(r => Array.isArray(r)) &&
    rk[0].length === 3 && rk[1].length === 1 && rkBs.length === 4 &&
    rkBs.slice(0, 3).map(b => b.label).join('|') === '🌞 今日运势|🌙 明日运势|📅 本月运势' &&
    rkBs.slice(0, 3).every(b => ENTRY.claim(b.data) === true) &&
    rkBs.slice(0, 3).map(b => JSON.stringify(ENTRY.officialQuery(ENTRY.parseQuery(b.data)))).join('|') ===
      '{"sx":"hou"}|{"sx":"hou","needTomorrow":"1"}|{"sx":"hou","needMonth":"1"}' &&
    rkBs[3].data === '挑选生肖', rkBs.map(b => b.label + '→' + b.data))

  const v2Built = ENTRY.buildResult(OFFICIAL, ENTRY.parseQuery('生肖运势 猴 今日'), BODY)
  ok('B16 结果 data 带 keyboard，正文不再堆「想换周期？发…」文字指令且零技术字段',
    !!v2Built && v2Built.ok === true && Array.isArray(v2Built.data.keyboard) &&
    flatKb(v2Built.data.keyboard).length === 4 &&
    !has(v2Built.data.replyText, '想换周期') && !has(v2Built.data.replyText, '2219-1') &&
    !has(v2Built.data.replyText, 'lucky_direction') && !has(v2Built.data.replyText, '`'))

  const vPick = KB.validate(KB.toOfficial(by['挑选生肖'].keyboard))
  const vRes = KB.validate(KB.toOfficial(rk))
  ok('B17 两套键盘转官方结构后 validate 全绿：12 生肖页 5 行 13 钮 / 结果页 2 行 4 钮',
    vPick.ok && vRes.ok && vPick.rows === 5 && vPick.buttons === 13 &&
    vRes.rows === 2 && vRes.buttons === 4, { pick: vPick, res: vRes })
}

/* ═════════════ C. 插件 run 真跑 ═════════════ */
async function runC() {
  section('C. 插件 run 真跑（官方样例三周期 / query 逐字 / form 恒空 / 各级错误 / 0 结果不编造）')
  const c1 = ctxOf(okResponder(OFFICIAL))
  const r1 = await ENTRY.run({ query: '生肖运势 猴 今日' }, c1)
  ok('C1 官方返回样例 → day 12 字段逐字映射，零本地编造',
    r1.ok && r1.data.schema === 'zodiac-horoscope/v1' && r1.data.shenxiao === '申猴' &&
    r1.data.sx === 'hou' && r1.data.period === 'day' && r1.data.time === '20200204' &&
    r1.data.fields.length === 12 && r1.data.extra.length === 0 &&
    r1.data.resId === OFFICIAL.showapi_res_id && r1.data.disclaimer.length > 0 &&
    has(r1.data.replyText, '蓝宝石') && has(r1.data.replyText, '正东方向') &&
    // 2026-11-15 展示净化：回复正文只给中文标签，英文字段名仍逐字留在 data.fields[].key。
    has(r1.data.replyText, '开运方向') && !has(r1.data.replyText, 'lucky_direction') &&
    r1.data.fields.some(f => f.key === 'lucky_direction'), r1.ok ? { n: r1.data.fields.length } : r1.error)

  ok('C2 今日请求逐字为「2219-1 + POST + showapiAppKey + query{sx:hou}」，form 恒空、零文档外参数',
    c1.calls.length === 1 && c1.calls[0].path === '/2219-1' && c1.calls[0].method === 'POST' &&
    c1.calls[0].credential === 'showapiAppKey' &&
    Object.keys(c1.calls[0].query).sort().join(',') === 'sx' && c1.calls[0].query.sx === 'hou' &&
    c1.calls[0].form && typeof c1.calls[0].form === 'object' &&
    Object.keys(c1.calls[0].form).length === 0, c1.calls[0])

  const c2 = ctxOf(okResponder(OFFICIAL))
  const r2 = await ENTRY.run({ query: '生肖运势 猴 明日' }, c2)
  ok('C3 明日 → query 只多 needTomorrow=1，取回 tomorrow 7 字段（form 仍恒空）',
    r2.ok && r2.data.period === 'tomorrow' && r2.data.fields.length === 7 &&
    Object.keys(c2.calls[0].query).sort().join(',') === 'needTomorrow,sx' &&
    c2.calls[0].query.needTomorrow === '1' && c2.calls[0].query.needMonth === undefined &&
    Object.keys(c2.calls[0].form).length === 0 &&
    has(r2.data.replyText, '今天的你容易在感情上受到打击'), r2.ok ? { n: r2.data.fields.length } : r2.error)

  const c3 = ctxOf(okResponder(OFFICIAL))
  const r3 = await ENTRY.run({ query: '生肖运势 猴 本月' }, c3)
  ok('C4 本月 → query 只多 needMonth=1，取回 month 8 字段（含 advice_txt / health_txt）',
    r3.ok && r3.data.period === 'month' && r3.data.fields.length === 8 &&
    Object.keys(c3.calls[0].query).sort().join(',') === 'needMonth,sx' &&
    c3.calls[0].query.needMonth === '1' && c3.calls[0].query.needTomorrow === undefined &&
    Object.keys(c3.calls[0].form).length === 0 &&
    has(r3.data.replyText, '与其临渊羡鱼，不如退而织网!') && has(r3.data.replyText, '身体健康'),
    r3.ok ? { n: r3.data.fields.length } : r3.error)

  const c5 = ctxOf(okResponder(OFFICIAL))
  const r5 = await ENTRY.run({ query: '生肖运势' }, c5)
  ok('C5 不给生肖 → ZODIAC_NO_SX 引导，绝不默认猜生肖、零外部请求、不消耗额度',
    !r5.ok && r5.error.code === 'ZODIAC_NO_SX' && has(r5.error.message, '不会替你默认猜一个生肖') &&
    c5.calls.length === 0 && r5.data.decline === false)

  const c6 = ctxOf(okResponder(OFFICIAL))
  const r6 = await ENTRY.run({ query: '' }, c6)
  ok('C6 桌面端空输入 → 同样 fail-closed 引导且 decline:true 静默放行，零外部请求',
    !r6.ok && r6.error.code === 'ZODIAC_NO_SX' && r6.data.decline === true && c6.calls.length === 0)

  const r7 = await ENTRY.run({ query: '生肖运势 鼠 今日' }, ctxOf(okResponder(
    { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} })))
  ok('C7 系统级错误 -1004 → 逐字回 SHOWAPI_RES_CODE + appKey err，绝不包装成功',
    !r7.ok && r7.error.code === 'SHOWAPI_RES_CODE' && has(r7.error.message, '-1004') &&
    has(r7.error.message, 'appKey err') && r7.data.decline === false)

  const r8 = await ENTRY.run({ query: '生肖运势 鼠 今日' }, ctxOf(okResponder(
    envelope({ ret_code: -1, remark: '服务繁忙' }))))
  ok('C8 业务级 ret_code=-1 → 逐字回上游 remark',
    !r8.ok && r8.error.code === 'ZODIAC_FAIL' && has(r8.error.message, '服务繁忙'))

  const emptyBodies = [
    envelope({ ret_code: 0, shenxiao: '申猴', day: {} }),
    envelope({ ret_code: 0, shenxiao: '申猴' }),
    envelope({ ret_code: 0, shenxiao: '申猴', day: { love_txt: '   ' } }),
    envelope({ ret_code: 0, shenxiao: '申猴', day: 'not-an-object' })
  ]
  const empties = []
  for (const b of emptyBodies) empties.push(await ENTRY.run({ query: '生肖运势 猴 今日' }, ctxOf(okResponder(b))))
  ok('C9 对应周期空对象 / 缺失 / 全空白 / 非对象四种 0 结果 → 全 ZODIAC_NO_SECTION，绝不编造兜底运势',
    empties.every(r => !r.ok && r.error.code === 'ZODIAC_NO_SECTION' && r.data.decline === false) &&
    empties.every(r => JSON.stringify(r).indexOf('蓝宝石') < 0),
    empties.map(r => r.error && r.error.code))

  const missCtx = ctxOf(() => ({ ok: false, error: { code: 'SHOWAPI_CREDENTIAL_MISSING', message: '尚未配置在线数据源凭据' } }))
  const r10 = await ENTRY.run({ query: '生肖运势 鼠 今日' }, missCtx)
  ok('C10 缺凭据 → 错误码原样透传，绝不假装查到',
    !r10.ok && r10.error.code === 'SHOWAPI_CREDENTIAL_MISSING' && missCtx.calls.length === 1)

  const r11 = await ENTRY.run({ query: '生肖运势 鼠 今日' }, { log: () => {} })
  ok('C11 主程序未给 requestJson → HTTP_NOT_AVAILABLE（插件不能自行联网）',
    !r11.ok && r11.error.code === 'HTTP_NOT_AVAILABLE')

  const r12 = await ENTRY.run({ query: '生肖运势 鼠 今日' }, ctxOf(() => (
    { ok: false, error: { code: 'HTTP_TIMEOUT', message: '上游请求超时' } })))
  const r13 = await ENTRY.run({ query: '生肖运势 鼠 今日' },
    { log: () => {}, requestJson: async () => { throw new Error('socket hang up') } })
  ok('C12 网络层错误码 / 请求异常都原样透传',
    !r12.ok && r12.error.code === 'HTTP_TIMEOUT' && !r13.ok &&
    r13.error.code === 'ZODIAC_REQUEST_ERROR' && has(r13.error.message, 'socket hang up'))

  const c14 = ctxOf(okResponder(OFFICIAL))
  const r14 = await ENTRY.run({ query: '你好' }, c14)
  ok('C13 非意图文本（插件中心试运行）→ decline:true 静默放行，零外部请求',
    !r14.ok && r14.error.code === 'ZODIAC_NO_INTENT' && r14.data.decline === true && c14.calls.length === 0)

  const r15 = await ENTRY.run({ query: '生肖运势 猴 今日' }, ctxOf(okResponder(
    envelope({ ret_code: 0, shenxiao: '申猴', day: { love_txt: '上游原文', upstream_new_key: '上游新字段原文' } }))))
  ok('C14 未识别上游字段原样收进 extra 并展示，绝不补写官方没给的字段',
    r15.ok && r15.data.extra.length === 1 && r15.data.extra[0].key === 'upstream_new_key' &&
    has(r15.data.replyText, '上游新字段原文') && has(r15.data.replyText, '上游原文'),
    r15.ok ? r15.data.extra : r15.error)

  const noShenxiao = await ENTRY.run({ query: '生肖运势 猴 今日' }, ctxOf(okResponder(
    envelope({ ret_code: 0, day: { love_txt: '上游原文' } }))))
  ok('C15 上游未给生肖名 → 标题退回请求生肖，且正文不暴露英文字段名，绝不臆造生肖中文名',
    noShenxiao.ok && noShenxiao.data.shenxiao === '猴' &&
    has(noShenxiao.data.replyText, '生肖运势 · 猴') &&
    !has(noShenxiao.data.replyText, 'shenxiao'))

  ok('C16 sources 真标本次调用（含 query 参数）与官方 OpenAPI 文档',
    r1.data.sources.length === 2 && r1.data.sources[0].path === 'route.showapi.com/2219-1' &&
    has(r1.data.sources[0].note, OFFICIAL.showapi_res_id) &&
    has(r1.data.sources[0].note, 'sx') &&
    r1.data.sources[1].path === 'www.showapi.com/openapi/market/2219.yaml')
}

/* ═════════════ D. 命令库 action 真跑 ═════════════ */
async function runD() {
  section('D. 命令库真跑（备用播种 / 三道门控 / 启用-收回-再启用 / QQ 主菜单）')
  {
    const store = makeStore()
    const H = loadCmds(SRC.cmds)
    const call = (a, p) => H[a]({ payload: p || {}, user: USER, coll: store.col })
    const lt = await call('command/list_module_templates')
    const tpl = (store.data['bot_module_templates'] || []).find(t => t.id === ZOD.STANDBY_ID)
    ok('D1 list_module_templates 在一级模板库播下 menu_zodiac_horoscope 备用卡（含 20 行分级命令）',
      lt.ok && !!tpl && tpl.sourceType === 'standby' && tpl.name === ZOD.spec.name &&
      (tpl.commands || []).length === 20 && (tpl.commands || []).some(c => c.parent === '鼠牛虎') &&
      (tpl.commands || []).every(c => c.data === c.name))

    const again = await call('command/list_module_templates')
    ok('D2 二次读取不重复播种（幂等）',
      again.ok && (store.data['bot_module_templates'] || []).filter(t => t.id === ZOD.STANDBY_ID).length === 1)
  }
  {
    const store = makeStore()
    const a1 = await ZOD.ensureChildren(store.col, SCOPE)
    ok('D3 门控①：模块未激活 → 零写入', a1.added === 0 && a1.reason === 'module-not-active')

    store.col('bot_modules').insertOne({ ...SCOPE, id: ZOD.STANDBY_ID, name: ZOD.spec.name, enabled: true })
    const a2 = await ZOD.ensureChildren(store.col, SCOPE)
    ok('D4 门控②：激活 + 0 行 → 补齐 20 行二~四级命令 + 落一条标记',
      a2.added === 20 && (store.data['custom_commands'] || []).length === 20 &&
      (store.data['bot_config'] || []).filter(d => d.type === ZOD.SEEDED_TYPE).length === 1 &&
      (store.data['custom_commands'] || []).every(c => c.sourceType === 'zodiac-horoscope-child' && c.parent !== undefined))

    const a3 = await ZOD.ensureChildren(store.col, SCOPE)
    ok('D5 门控③：已有标记 → 二次运行零动作（幂等、不复活）',
      a3.added === 0 && a3.reason === 'already-seeded' && (store.data['custom_commands'] || []).length === 20)

    const store2 = makeStore()
    store2.col('bot_modules').insertOne({ ...SCOPE, id: ZOD.STANDBY_ID, enabled: true })
    store2.col('custom_commands').insertOne({ ...SCOPE, module: ZOD.STANDBY_ID, name: '我自己建的', banked: true, enabled: false })
    const a4 = await ZOD.ensureChildren(store2.col, SCOPE)
    ok('D6 已有任何原始行（含 banked / 停用）→ 只落标记，绝不覆盖用户数据',
      a4.added === 0 && a4.reason === 'already-present' && (store2.data['custom_commands'] || []).length === 1)
  }
  {
    const store = makeStore()
    const H = loadCmds(SRC.cmds)
    const call = (a, p) => H[a]({ payload: p || {}, user: USER, coll: store.col })
    await call('command/list_module_templates')
    const act = await call('command/template_activate', { id: ZOD.STANDBY_ID })
    const mod = (store.data['bot_modules'] || []).find(m => m.id === ZOD.STANDBY_ID)
    const oc = (store.data['bot_config'] || []).find(d => d.type === 'command_order_override') || {}
    ok('D7 启用备用组件 → bot_modules 激活 + 20 行进 custom_commands + 进 moduleOrder',
      act.ok && mod && mod.enabled === true &&
      (store.data['custom_commands'] || []).filter(c => c.module === ZOD.STANDBY_ID).length === 20 &&
      (oc.moduleOrder || []).indexOf(ZOD.STANDBY_ID) >= 0)

    const bank = await call('command/template_bank', { id: ZOD.STANDBY_ID })
    const tpl = (store.data['bot_module_templates'] || []).find(t => t.sourceId === ZOD.STANDBY_ID)
    ok('D8 收回为备用 → 模块/命令清除 + 模板重建且完整保留 data（状态可回退）',
      bank.ok && !(store.data['bot_modules'] || []).find(m => m.id === ZOD.STANDBY_ID) &&
      (store.data['custom_commands'] || []).filter(c => c.module === ZOD.STANDBY_ID).length === 0 &&
      !!tpl && (tpl.commands || []).length === 20 && (tpl.commands || []).every(c => c.data === c.name))

    const act2 = await call('command/template_activate', { id: tpl.id })
    ok('D9 再启用 → 20 行按钮触发串仍在，四级下钻不断裂',
      act2.ok && (store.data['custom_commands'] || []).filter(c => c.module === ZOD.STANDBY_ID).length === 20 &&
      (store.data['custom_commands'] || []).every(c => c.data === c.name))
  }
  {
    const kb = MENU.mainMenuKeyboardForOrder([ZOD.STANDBY_ID], [], [
      { id: ZOD.STANDBY_ID, name: ZOD.spec.name, icon: ZOD.spec.icon }
    ])
    const buttons = flatKb(kb)
    ok('D10 激活的用户模块进 QQ 主菜单（16 钮），且按钮 data 为模块名（点开子菜单）',
      buttons.length === 16 && !!buttons.find(b => has(b.label, '生肖运势馆') && b.data === ZOD.spec.name),
      buttons.map(b => b.label).join('|'))
  }
  // ── v2：真实库早已写过补齐标记，旧版「四组下钻」行必须被幂等升级 ──
  {
    const store = makeStore()
    store.col('bot_modules').insertOne({ ...SCOPE, id: ZOD.STANDBY_ID, name: ZOD.spec.name, enabled: true })
    store.col('bot_config').insertOne({ ...SCOPE, type: ZOD.SEEDED_TYPE, added: 20 })
    const legacyKb = [
      [ZOD.callButton('🐭 鼠牛虎', '鼠牛虎'), ZOD.callButton('🐰 兔龙蛇', '兔龙蛇')],
      [ZOD.callButton('🐴 马羊猴', '马羊猴'), ZOD.callButton('🐔 鸡狗猪', '鸡狗猪')],
      [ZOD.backButton()]
    ]
    store.col('custom_commands').insertOne({
      ...SCOPE, id: 'cc_legacy_pick', module: ZOD.STANDBY_ID,
      name: '挑选生肖', label: '🐭 挑选生肖', data: '挑选生肖',
      reply: '旧版：选一组，再挑一个生肖', keyboard: legacyKb,
      parent: '', enabled: true, sourceType: 'zodiac-horoscope-child'
    })
    for (let i = 1; i < 20; i++) {
      store.col('custom_commands').insertOne({
        ...SCOPE, id: 'cc_other_' + i, module: ZOD.STANDBY_ID,
        name: '其它' + i, data: '其它' + i, enabled: true, sourceType: 'zodiac-horoscope-child'
      })
    }
    const res = await ZOD.ensureChildren(store.col, SCOPE)
    const row = (store.data['custom_commands'] || []).find(c => c.name === '挑选生肖')
    const ds = flatKb(row.keyboard).map(b => b.data)
    ok('D11 标记已存在也升级：旧四组键盘 → 12 生肖直连 13 钮，零新增行、不复活/不删除任何行',
      res.added === 0 && res.reason === 'already-seeded' &&
      (store.data['custom_commands'] || []).length === 20 &&
      ds.length === 13 && ds.slice(0, 12).every(d => ENTRY.claim(d) === true) &&
      ds[12] === ZOD.MODULE_NAME &&
      !ds.some(d => ZOD.LEGACY_GROUP_DATA.indexOf(d) >= 0) &&
      !has(row.reply, 'sx') && has(row.reply, '不是请求参数'),
      { reason: res.reason, added: res.added, n: ds.length })

    const before = JSON.stringify(row.keyboard)
    await ZOD.ensureChildren(store.col, SCOPE)
    ok('D12 二次运行不再改动已升级行（幂等）', JSON.stringify(row.keyboard) === before)
  }
  {
    const store = makeStore()
    store.col('bot_modules').insertOne({ ...SCOPE, id: ZOD.STANDBY_ID, enabled: true })
    store.col('bot_config').insertOne({ ...SCOPE, type: ZOD.SEEDED_TYPE })
    store.col('custom_commands').insertOne({
      ...SCOPE, id: 'cc_custom', module: ZOD.STANDBY_ID, name: '挑选生肖', data: '挑选生肖',
      reply: '我自己改的说明', keyboard: [[{ label: '我的按钮', data: '我的指令' }]],
      sourceType: 'zodiac-horoscope-child'
    })
    await ZOD.ensureChildren(store.col, SCOPE)
    const row = store.data['custom_commands'][0]
    ok('D13 用户自行改过的「挑选生肖」键盘绝不覆盖（只在旧默认值下升级）',
      row.reply === '我自己改的说明' && flatKb(row.keyboard)[0].data === '我的指令')
  }
  // ── v2.1（2026-11-16）：键盘已是 v2、reply 仍是 v1 技术文案的内置行必须刷新 ──
  {
    const store = makeStore()
    store.col('bot_modules').insertOne({ ...SCOPE, id: ZOD.STANDBY_ID, enabled: true })
    store.col('bot_config').insertOne({ ...SCOPE, type: ZOD.SEEDED_TYPE, added: 20 })
    const stale = '不传任何可选参数，取回 `showapi_res_body.day`；官方 3 个 query 参数 `sx`/`needTomorrow`/`needMonth`，接入点 2219-1。'
    for (let i = 0; i < ZOD.spec.commands.length; i++) {
      const c = ZOD.spec.commands[i]
      store.col('custom_commands').insertOne({
        ...SCOPE, id: 'cc_' + i, module: ZOD.STANDBY_ID, name: c.name,
        keyboard: c.keyboard, reply: stale,
        parent: String(c.parent || ''), sourceType: 'zodiac-horoscope-child'
      })
    }
    const refreshed = await ZOD.migrateStaleZodiacReplies(store.col, SCOPE)
    ok('D14 20 行键盘已是 v2、reply 仍带 v1 技术指纹 → 全部刷新为净化文案',
      refreshed === 20 &&
      store.data['custom_commands'].every(r => r.reply === ZOD.spec.commands.find(c => c.name === r.name).reply),
      { refreshed })
    const snap = JSON.stringify(store.data['custom_commands'].map(r => r.reply))
    const again = await ZOD.migrateStaleZodiacReplies(store.col, SCOPE)
    ok('D15 再次运行零刷新、零改动（刷新后技术指纹消失，天然幂等）',
      again === 0 && JSON.stringify(store.data['custom_commands'].map(r => r.reply)) === snap,
      { again })
  }
  {
    const store = makeStore()
    store.col('bot_modules').insertOne({ ...SCOPE, id: ZOD.STANDBY_ID, enabled: true })
    store.col('bot_config').insertOne({ ...SCOPE, type: ZOD.SEEDED_TYPE, added: 20 })
    const stale = '查询 `sx=shu`，接入点 2219-1，取回 `showapi_res_body.day`。'
    store.col('custom_commands').insertOne({
      ...SCOPE, id: 'cc_custom', module: ZOD.STANDBY_ID, name: '今日运势',
      keyboard: [[{ label: '我的钮', data: '我的指令' }]], reply: stale,
      sourceType: 'zodiac-horoscope-child'
    })
    await ZOD.ensureChildren(store.col, SCOPE)
    ok('D16 用户改过键盘的内置行即使 reply 仍是旧文案也绝不覆盖（签名不同即跳过）',
      store.data['custom_commands'][0].reply === stale)
  }
  {
    // 2026-11-16 真实故障：bot_modules.name 写成裸「生肖运势」，与插件触发词撞车。
    const store = makeStore()
    store.col('bot_modules').insertOne({ ...SCOPE, id: ZOD.STANDBY_ID, name: ZOD.STALE_MODULE_NAME, enabled: true })
    store.col('bot_config').insertOne({ ...SCOPE, type: ZOD.SEEDED_TYPE, added: 20 })
    const fixed = await ZOD.migrateZodiacModuleName(store.col, SCOPE)
    const row = store.data['bot_modules'][0]
    ok('D17 历史裸名「生肖运势」→ 权威名「🐲 生肖运势馆」（去插件触发词撞车）',
      fixed === 1 && row.name === ZOD.MODULE_NAME, { fixed, name: row.name })
    const again = await ZOD.migrateZodiacModuleName(store.col, SCOPE)
    ok('D18 名字已权威 ⇒ 二次运行零改动（幂等）', again === 0 && row.name === ZOD.MODULE_NAME, { again })
  }
  {
    // 用户自定义名不能被当成历史裸名覆盖。
    const store = makeStore()
    store.col('bot_modules').insertOne({ ...SCOPE, id: ZOD.STANDBY_ID, name: '我的生肖馆', enabled: true })
    const fixed = await ZOD.migrateZodiacModuleName(store.col, SCOPE)
    ok('D19 用户自定义模块名绝不覆盖（只修已知历史裸名）',
      fixed === 0 && store.data['bot_modules'][0].name === '我的生肖馆', { fixed })
  }
  {
    // 真实库旧名 + 补齐标记已在 ⇒ ensureChildren 仍必须在门控前把名字升级。
    const store = makeStore()
    store.col('bot_modules').insertOne({ ...SCOPE, id: ZOD.STANDBY_ID, name: ZOD.STALE_MODULE_NAME, enabled: true })
    store.col('bot_config').insertOne({ ...SCOPE, type: ZOD.SEEDED_TYPE, added: 20 })
    for (let i = 0; i < ZOD.spec.commands.length; i++) {
      const c = ZOD.spec.commands[i]
      store.col('custom_commands').insertOne({
        ...SCOPE, id: 'cc_' + i, module: ZOD.STANDBY_ID, name: c.name,
        keyboard: c.keyboard, reply: c.reply, parent: String(c.parent || ''),
        sourceType: 'zodiac-horoscope-child'
      })
    }
    const r = await ZOD.ensureChildren(store.col, SCOPE)
    ok('D20 旧库恒走 already-seeded 也照样把裸名升级（在门控之前）',
      r.reason === 'already-seeded' && store.data['bot_modules'][0].name === ZOD.MODULE_NAME,
      { reason: r.reason, name: store.data['bot_modules'][0].name })
  }
}

/* ═════════════ E. QQ 端到端 ═════════════ */
function eData() {
  return {
    bot_config: [{ ...SCOPE, type: 'command_order_override' }],
    bot_modules: [{ ...SCOPE, id: ZOD.STANDBY_ID, name: ZOD.spec.name, icon: ZOD.spec.icon, desc: ZOD.spec.desc, enabled: true }],
    custom_commands: ZOD.spec.commands.map((c, i) => ({
      ...SCOPE, id: 'cc_zod_' + i, module: ZOD.STANDBY_ID, name: c.name, label: c.label,
      data: c.data, reply: c.reply, keyboard: c.keyboard, parent: c.parent, enabled: true
    }))
  }
}
async function runE() {
  section('E. QQ 端到端（L1 → L2 → L3 → L4 → 真调按钮 → 插件认领 → 真跑）')
  const data = eData()
  const db = dbOf(data)
  const ctx = { botAppId: 'bot_zod', ownerUserId: 'u_zod' }

  const l2 = await RC.userModuleMenuForBot(db, ctx, ZOD.spec.name)
  const l2b = flatKb(l2 && l2.keyboard)
  ok('E1 点一级「🐲 生肖运势馆」→ L2 子菜单只出 4 个顶层按钮（20 行不平铺）',
    !!(l2 && l2._source === 'user_module') && l2b.length === 4 &&
    l2b.map(b => b.data).join(',') === '挑选生肖,今日运势,明日与月运,玩法说明', l2b.map(b => b.label))

  const emptyData = {
    bot_config: [{ ...SCOPE, type: 'command_order_override' }],
    bot_modules: [{ ...SCOPE, id: ZOD.STANDBY_ID, name: ZOD.spec.name, enabled: true }],
    custom_commands: []
  }
  const l2Empty = await RC.userModuleMenuForBot(dbOf(emptyData), ctx, ZOD.spec.name)
  ok('E2 半生成态（0 行）只读兜底也只出 4 个顶层按钮，零写入零编造',
    !!l2Empty && flatKb(l2Empty.keyboard).length === 4 && emptyData.custom_commands.length === 0)

  const tL2 = await RC.lookupTemplate(db, '挑选生肖', ctx)
  const bL2 = flatKb(tL2 && tL2.keyboard)
  ok('E3 点 L2「挑选生肖」→ 命中同名行，直接出 12 个生肖真调按钮 + 返回（不再四组下钻）',
    !!tL2 && tL2._source === 'custom_command' &&
    bL2.length === 13 && bL2.slice(0, 12).every(b => ENTRY.claim(b.data) === true) &&
    bL2[12].data === ZOD.MODULE_NAME &&
    ['鼠牛虎', '兔龙蛇', '马羊猴', '鸡狗猪'].every(n => !bL2.some(b => b.data === n)) &&
    has(tL2.content, '不是请求参数'))

  const tL3 = await RC.lookupTemplate(db, '马羊猴', ctx)
  const bL3 = flatKb(tL3 && tL3.keyboard)
  ok('E4 点 L3「马羊猴」→ 出 L4 三个生肖按钮（层级真实到第四级）',
    !!tL3 && ['马羊猴·马', '马羊猴·羊', '马羊猴·猴']
      .every(n => bL3.some(b => b.data === n)))

  const tL4 = await RC.lookupTemplate(db, '马羊猴·马', ctx)
  const bL4 = flatKb(tL4 && tL4.keyboard)
  const callBtns = bL4.filter(b => ENTRY.claim(b.data))
  ok('E5 点 L4「马」→ 出 3 个 enter:true 真调按钮，正文纯中文（无 sx=ma）且写明不默认猜生肖',
    !!tL4 && callBtns.length === 3 && callBtns.every(b => b.enter === true) &&
    !has(tL4.content, 'sx=') && !has(tL4.content, '`') &&
    has(tL4.content, '绝不默认替你猜一个'))

  const tNone = await RC.lookupTemplate(db, RC.normalize(callBtns[0].data), ctx)
  ok('E6 最终触发串不会被模板链误命中（落到插件认领链路）', !tNone)
  ok('E7 最终触发串被 zodiac-horoscope-showapi 真认领 → 三周期 query 逐字',
    callBtns.every(b => ENTRY.claim(b.data) === true) &&
    callBtns.map(b => JSON.stringify(ENTRY.officialQuery(ENTRY.parseQuery(b.data)))).join('|') ===
      '{"sx":"ma"}|{"sx":"ma","needTomorrow":"1"}|{"sx":"ma","needMonth":"1"}',
    callBtns.map(b => ENTRY.officialQuery(ENTRY.parseQuery(b.data))))

  const cE = ctxOf(okResponder(OFFICIAL))
  const rE = await ENTRY.run({ text: callBtns[2].data }, cE)
  ok('E8 端到端真跑：从 L4「本月」按钮出发，query 只 sx+needMonth，回上游真实 8 字段',
    rE.ok && rE.data.fields.length === 8 && rE.data.period === 'month' &&
    has(rE.data.replyText, '与其临渊羡鱼，不如退而织网!') &&
    cE.calls[0].path === '/2219-1' && cE.calls[0].query.needMonth === '1' &&
    Object.keys(cE.calls[0].form).length === 0)

  const tToday = await RC.lookupTemplate(db, '今日运势', ctx)
  const tMonth = await RC.lookupTemplate(db, '明日与月运', ctx)
  const todayCalls = flatKb(tToday && tToday.keyboard).filter(b => ENTRY.claim(b.data))
  const monthCalls = flatKb(tMonth && tMonth.keyboard).filter(b => ENTRY.claim(b.data))
  ok('E9 「今日运势」「明日与月运」两个 L2 页的真调示例按钮同样闭环（共 6 个）',
    todayCalls.length === 3 && monthCalls.length === 3 &&
    todayCalls.concat(monthCalls).every(b => b.enter === true))

  const otherData = {
    bot_config: [{ ...SCOPE, type: 'command_order_override' }],
    bot_modules: [{ ...SCOPE, id: 'menu_constellation', name: '🔮 星座助手', enabled: true }],
    custom_commands: [
      { ...SCOPE, module: 'menu_constellation', name: '星座运势', label: '🔮 星座运势', data: '星座运势', enabled: true },
      { ...SCOPE, module: 'menu_constellation', name: '星座配对', label: '💞 星座配对', data: '星座配对', enabled: true }
    ]
  }
  const other = await RC.userModuleMenuForBot(dbOf(otherData), ctx, '🔮 星座助手')
  ok('E10 顶层过滤只对三个 20 行模块生效，星座助手等既有用户模块一字不变',
    !!other && flatKb(other.keyboard).length === 2)

  // ── v2 主链路端到端：12 生肖按钮 → 真查今日 → 结果页换周期 / 换生肖 ──
  const cV2 = ctxOf(okResponder(OFFICIAL))
  const rV2 = await ENTRY.run({ text: '生肖运势 马 今日' }, cV2)
  const v2Kb = rV2.ok ? flatKb(rV2.data.keyboard) : []
  const backTpl = await RC.lookupTemplate(db, '挑选生肖', ctx)
  ok('E11 点 12 生肖里的「马」→ 真查今日（query 只 sx=ma）+ 结果页四钮 + 返回钮能回 12 生肖页',
    rV2.ok && cV2.calls.length === 1 && cV2.calls[0].path === '/2219-1' &&
    cV2.calls[0].query.sx === 'ma' && Object.keys(cV2.calls[0].query).join(',') === 'sx' &&
    v2Kb.length === 4 && v2Kb.slice(0, 3).every(b => ENTRY.claim(b.data) === true) &&
    v2Kb[3].data === '挑选生肖' && !!backTpl && flatKb(backTpl.keyboard).length === 13,
    { n: v2Kb.length, back: v2Kb[3] && v2Kb[3].data })

  const cV2b = ctxOf(okResponder(OFFICIAL))
  const rV2b = await ENTRY.run({ text: v2Kb[1].data }, cV2b)
  ok('E12 点结果页「明日运势」→ 真查明日（needTomorrow=1），结果页键盘仍带返回换生肖',
    rV2b.ok && rV2b.data.period === 'tomorrow' &&
    cV2b.calls.length === 1 && cV2b.calls[0].query.needTomorrow === '1' &&
    Object.keys(cV2b.calls[0].form).length === 0 &&
    flatKb(rV2b.data.keyboard)[3].data === '挑选生肖',
    rV2b.ok ? { period: rV2b.data.period, kb: flatKb(rV2b.data.keyboard).map(b => b.data) } : rV2b.error)

  // ── 2026-11-16 真实故障：历史裸名模块把真调串抢先命中成介绍页 ──
  const staleData = eData()
  staleData.bot_modules[0].name = ZOD.STALE_MODULE_NAME   // 复刻真实库旧名
  const staleDb = dbOf(staleData)
  const hijack = await RC.userModuleMenuForBot(staleDb, ctx, '生肖运势 牛 今日')
  ok('E13 历史裸名 + 真调串「生肖运势 牛 今日」→ 绝不被模块介绍页劫持（返回 null 让位插件）',
    !hijack, hijack && String(hijack.content).slice(0, 50))
  const stillMenu = await RC.userModuleMenuForBot(staleDb, ctx, ZOD.STALE_MODULE_NAME)
  ok('E14 裸模块名本身仍能点进子菜单（点一级按钮零回归）',
    !!(stillMenu && stillMenu._source === 'user_module') && flatKb(stillMenu.keyboard).length === 4)
  const realClaim = ENTRY.claim('生肖运势 牛 今日')
  ok('E15 该真调串被 zodiac 插件认领 → 真正查 2219-1 而非回介绍页', realClaim === true)
  const rNiu = await ENTRY.run({ text: '生肖运势 牛 今日' }, ctxOf(okResponder(OFFICIAL)))
  ok('E16 "生肖运势 牛 今日" 端到端真跑 → sx=niu、逐字回上游今日字段',
    rNiu.ok && rNiu.data.sx === 'niu' && rNiu.data.period === 'day' &&
    has(rNiu.data.replyText, '爱情运势'),
    rNiu.ok ? { sx: rNiu.data.sx, period: rNiu.data.period } : rNiu.error)
  // 权威名：整串点按钮仍是子菜单，真调串仍让位——两条同时成立。
  const okMenu = await RC.userModuleMenuForBot(db, ctx, ZOD.spec.name)
  ok('E17 权威名「🐲 生肖运势馆」点按钮仍出子菜单，真调串仍 return null（双路径）',
    !!(okMenu && flatKb(okMenu.keyboard).length === 4) &&
    !(await RC.userModuleMenuForBot(db, ctx, '生肖运势 牛 今日')))
}

/* ═════════════ F. 变异翻红 ═════════════ */
async function runF() {
  section('F. 变异翻红（逐字替换后真跑，必须真的破坏特性）')
  // M1 臆造官方不存在的第 4 个参数
  {
    const v = compile(replaceOnce(SRC.index,
      "  if (p.period === 'month') q.needMonth = '1'\n  return q",
      "  if (p.period === 'month') q.needMonth = '1'\n  q.topic = p.period\n  return q",
      'M1 臆造第 4 个参数'), path.join(ROOT, P.index), {})
    const c = ctxOf(okResponder(OFFICIAL))
    await v.run({ query: '生肖运势 猴 本月' }, c)
    ok('M1 往 officialQuery 塞官方没有的 topic → 3 参数契约翻红',
      Object.keys(c.calls[0].query).length === 3 && c.calls[0].query.topic === 'month'); mutations++
  }
  // M2 把 in:query 的参数误放 POST 表单体（lunar-showapi 曾有同款真实缺陷）
  {
    const v = compile(replaceOnce(SRC.index,
      'query: officialQuery(p), form: {}',
      'query: {}, form: officialQuery(p)',
      'M2 query 误放 form'), path.join(ROOT, P.index), {})
    const c = ctxOf(okResponder(OFFICIAL))
    await v.run({ query: '生肖运势 猴 今日' }, c)
    ok('M2 把官方 in:query 的 sx 放进 POST 表单 → 参数位置契约翻红',
      Object.keys(c.calls[0].query).length === 0 && c.calls[0].form.sx === 'hou'); mutations++
  }
  // M3 缺生肖时默认猜「鼠」
  {
    const v = compile(replaceOnce(SRC.index,
      "  if (!p.sx) return declineErr('ZODIAC_NO_SX', ERR_MSG.ZODIAC_NO_SX, explicit)",
      "  if (!p.sx) { p.sx = 'shu'; p.cn = '鼠' }",
      'M3 默认猜生肖'), path.join(ROOT, P.index), {})
    const c = ctxOf(okResponder(OFFICIAL))
    await v.run({ query: '生肖运势' }, c)
    ok('M3 不给生肖就默认猜「鼠」→ 必填参数 / 不臆造契约翻红',
      c.calls.length === 1 && c.calls[0].query.sx === 'shu'); mutations++
  }
  // M4 本地编造兜底运势
  {
    const v = compile(replaceOnce(SRC.index,
      '  const fields = []',
      "  const fields = [{ key: 'love_txt', label: '爱情运势', value: '今天会有好事发生（本地编造）', star: false }]",
      'M4 本地兜底运势'), path.join(ROOT, P.index), {})
    const r = await v.run({ query: '生肖运势 猴 今日' }, ctxOf(okResponder(
      envelope({ ret_code: 0, shenxiao: '申猴', day: {} }))))
    ok('M4 加内置兜底运势 → 上游 0 结果时凭空出现本地文案（翻红）',
      r.ok === true && has(r.data.replyText, '本地编造')); mutations++
  }
  // M5 isTopLevel 恒 true → QQ 子菜单平铺 20 个
  {
    const fake = compile(replaceOnce(SRC.module,
      "  return !String((cmd && cmd.parent) || '')", "  return true", 'M5 顶层过滤失效'),
      path.join(ROOT, P.module), {})
    const rcMut = compile(SRC.reply, path.join(ROOT, P.reply), { './data/zodiacModule': fake })
    const menu = await rcMut.userModuleMenuForBot(dbOf(eData()),
      { botAppId: 'bot_zod', ownerUserId: 'u_zod' }, ZOD.spec.name)
    ok('M5 顶层过滤失效 → L2 子菜单把 20 行全平铺（层级判据翻红）',
      !!menu && flatKb(menu.keyboard).length > 4, menu && flatKb(menu.keyboard).length); mutations++
  }
  // M6 去掉 command/list 的自愈 → 半生成态永远 0 个按钮
  {
    const mutated = replaceOnce(SRC.cmds,
      "    try { await zodiac.ensureChildren(coll, s) } catch (e) { /* 自愈失败不阻断目录读取 */ }",
      "    /* mutated: skip zodiac ensureChildren */", 'M6 去掉自愈')
    const store = makeStore()
    store.col('bot_modules').insertOne({ ...SCOPE, id: ZOD.STANDBY_ID, name: ZOD.spec.name, enabled: true })
    const H = loadCmds(mutated)
    const list = await H['command/list']({ payload: {}, user: USER, coll: store.col })
    const mod = (list.data.modules || []).find(m => m.id === ZOD.STANDBY_ID)
    ok('M6 去掉自愈 → 半生成态一级按钮仍是 0 个按钮（特性翻红）',
      !(store.data['custom_commands'] || []).length &&
      (!mod || !(mod.commands || []).length), mod && (mod.commands || []).length); mutations++
  }
  // M7 备用卡播种指向错误 id → 一级模板库没有生肖备用组件
  {
    const mutated = replaceOnce(SRC.cmds,
      'const zid = zodiac.STANDBY_ID', "const zid = 'menu___mutated___'", 'M7 播种 id 被改')
    const store = makeStore()
    const H = loadCmds(mutated)
    await H['command/list_module_templates']({ payload: {}, user: USER, coll: store.col })
    ok('M7 备用卡播种 id 被改 → 一级模板库里找不到 menu_zodiac_horoscope（翻红）',
      !(store.data['bot_module_templates'] || []).find(t => t.id === ZOD.STANDBY_ID)); mutations++
  }
  // M8 replyCatalog 漏掉 zodiac 的顶层过滤 → L2 平铺 20 行
  {
    const mutated = replaceOnce(SRC.reply,
      "        : String(mod.id) === zodiac.STANDBY_ID ? zodiac.isTopLevel\n          : String(mod.id) === hotWords.STANDBY_ID ? hotWords.isTopLevel\n            : null",
      "        : String(mod.id) === hotWords.STANDBY_ID ? hotWords.isTopLevel\n          : null", 'M8 顶层分派漏 zodiac')
    const rcMut = compile(mutated, path.join(ROOT, P.reply), {})
    const menu = await rcMut.userModuleMenuForBot(dbOf(eData()),
      { botAppId: 'bot_zod', ownerUserId: 'u_zod' }, ZOD.spec.name)
    ok('M8 replyCatalog 漏掉 zodiac 分派 → L2 子菜单平铺 20 个按钮（翻红）',
      !!menu && flatKb(menu.keyboard).length > 4, menu && flatKb(menu.keyboard).length); mutations++
  }
  // M9 12 生肖页丢掉末行「返回子菜单」
  {
    const fake = compile(replaceOnce(SRC.module,
      "  rows.push([backButton()])\n  return rows", "  return rows", 'M9 丢返回按钮'),
      path.join(ROOT, P.module), {})
    const kb = flatKb(fake.spec.commands.find(c => c.name === '挑选生肖').keyboard)
    ok('M9 12 生肖页丢掉末行返回 → 只剩 12 钮、无法回上级（翻红）',
      kb.length === 12 && !kb.some(b => b.data === ZOD.MODULE_NAME), kb.length); mutations++
  }
  // M10 结果页「返回挑选生肖」口令写错 → 死链
  {
    const fake = compile(replaceOnce(SRC.index,
      "{ label: '🔙 返回挑选生肖', data: '挑选生肖', enter: true }",
      "{ label: '🔙 返回挑选生肖', data: '返回一下', enter: true }", 'M10 返回口令写错'),
      path.join(ROOT, P.index), {})
    const kb = flatKb(fake.resultKeyboard(fake.parseQuery('生肖运势 猴 今日')))
    const normal = flatKb(ENTRY.resultKeyboard(ENTRY.parseQuery('生肖运势 猴 今日')))
    const tGood = await RC.lookupTemplate(dbOf(eData()), '挑选生肖', { botAppId: 'bot_zod', ownerUserId: 'u_zod' })
    const tBad = await RC.lookupTemplate(dbOf(eData()), kb[3].data, { botAppId: 'bot_zod', ownerUserId: 'u_zod' })
    ok('M10 结果页返回口令写错 → 命中不到 12 生肖页（正常版能命中，变异成死链）',
      !!tGood && !tBad && normal[3].data === '挑选生肖' && kb[3].data !== '挑选生肖',
      { good: !!tGood, bad: !!tBad, data: kb[3].data }); mutations++
  }
  // M11 跳过真实库旧行升级 → 已播种的旧四组键盘永远刷不掉
  {
    const fake = compile(replaceOnce(SRC.module,
      "  try { await migrateLegacyZodiacRows(coll, s) } catch (e) { /* 升级失败不阻断目录读取 */ }",
      "  /* mutated: skip legacy upgrade */", 'M11 跳过旧行升级'),
      path.join(ROOT, P.module), {})
    const store = makeStore()
    store.col('bot_modules').insertOne({ ...SCOPE, id: ZOD.STANDBY_ID, enabled: true })
    store.col('bot_config').insertOne({ ...SCOPE, type: ZOD.SEEDED_TYPE, added: 20 })
    store.col('custom_commands').insertOne({
      ...SCOPE, id: 'cc_legacy_pick', module: ZOD.STANDBY_ID,
      name: '挑选生肖', data: '挑选生肖', reply: '旧版：选一组',
      keyboard: [
        [ZOD.callButton('🐭 鼠牛虎', '鼠牛虎'), ZOD.callButton('🐰 兔龙蛇', '兔龙蛇')],
        [ZOD.callButton('🐴 马羊猴', '马羊猴'), ZOD.callButton('🐔 鸡狗猪', '鸡狗猪')],
        [ZOD.backButton()]
      ], sourceType: 'zodiac-horoscope-child'
    })
    for (let i = 1; i < 20; i++) {
      store.col('custom_commands').insertOne({
        ...SCOPE, id: 'cc_other_' + i, module: ZOD.STANDBY_ID,
        name: '其它' + i, data: '其它' + i, sourceType: 'zodiac-horoscope-child'
      })
    }
    await fake.ensureChildren(store.col, SCOPE)
    const row = (store.data['custom_commands'] || []).find(c => c.name === '挑选生肖')
    ok('M11 跳过旧行升级 → 真实库仍停在四组下钻键盘（翻红）',
      flatKb(row.keyboard).some(b => b.data === '鼠牛虎') &&
      flatKb(row.keyboard).length === 5, flatKb(row.keyboard).map(b => b.data)); mutations++
  }
  // M12 去掉 reply 文案刷新 → already-seeded 旧库永远回传 v1 技术说明
  {
    const fake = compile(replaceOnce(SRC.module,
      "  try { await migrateStaleZodiacReplies(coll, s) } catch (e) { /* 文案刷新失败不阻断目录读取 */ }",
      "  /* mutated: skip stale reply refresh */", 'M12 跳过 reply 刷新'),
      path.join(ROOT, P.module), {})
    const store = makeStore()
    store.col('bot_modules').insertOne({ ...SCOPE, id: ZOD.STANDBY_ID, enabled: true })
    store.col('bot_config').insertOne({ ...SCOPE, type: ZOD.SEEDED_TYPE, added: 20 })
    const stale = '取回 `showapi_res_body.day`，query `sx`，接入点 2219-1。'
    for (let i = 0; i < ZOD.spec.commands.length; i++) {
      const c = ZOD.spec.commands[i]
      store.col('custom_commands').insertOne({
        ...SCOPE, id: 'cc_' + i, module: ZOD.STANDBY_ID, name: c.name,
        keyboard: c.keyboard, reply: stale,
        parent: String(c.parent || ''), sourceType: 'zodiac-horoscope-child'
      })
    }
    await fake.ensureChildren(store.col, SCOPE)
    const stillStale = store.data['custom_commands'].every(r => r.reply === stale)
    // 同一库换成正常模块立刻刷新，证明差异只来自「去掉那一行调用」，非变异假绿
    await ZOD.ensureChildren(store.col, SCOPE)
    const normalClean = store.data['custom_commands'].every(
      r => r.reply === ZOD.spec.commands.find(c => c.name === r.name).reply)
    ok('M12 去掉 reply 文案刷新 → 旧库仍回 v1 技术说明，正常模块则刷新（翻红）',
      stillStale && normalClean); mutations++
  }
  // M13 去掉 name 自愈 → 裸名永远留库，真调串继续被介绍页吃掉
  {
    const fake = compile(replaceOnce(SRC.module,
      "  try { await migrateZodiacModuleName(coll, s) } catch (e) { /* 模块名修复失败不阻断目录读取 */ }",
      "  /* mutated: skip name heal */", 'M13 跳过模块名自愈'),
      path.join(ROOT, P.module), {})
    const store = makeStore()
    store.col('bot_modules').insertOne({ ...SCOPE, id: ZOD.STANDBY_ID, name: ZOD.STALE_MODULE_NAME, enabled: true })
    store.col('bot_config').insertOne({ ...SCOPE, type: ZOD.SEEDED_TYPE, added: 20 })
    await fake.ensureChildren(store.col, SCOPE)
    const stillStale = store.data['bot_modules'][0].name === ZOD.STALE_MODULE_NAME
    // 同一库换成正常模块立刻修好，证明差异只来自那一行调用
    await ZOD.ensureChildren(store.col, SCOPE)
    const normalFixed = store.data['bot_modules'][0].name === ZOD.MODULE_NAME
    ok('M13 去掉模块名自愈 → 裸名留库、真调串仍被劫持；正常模块则修好（翻红）',
      stillStale && normalFixed); mutations++
  }
  // M14 去掉 replyCatalog 运行时让位判据 → 真调串又被模块介绍页抢先命中
  {
    const mutated = replaceOnce(SRC.reply,
      "    const rest = v.slice(key.length).trim()\n    const exactOnly = !!rest",
      "    const rest = ''\n    const exactOnly = false", 'M14 去掉让位判据')
    const rcMut = compile(mutated, path.join(ROOT, P.reply), {})
    const staleData = eData()
    staleData.bot_modules[0].name = ZOD.STALE_MODULE_NAME
    const hijack = await rcMut.userModuleMenuForBot(dbOf(staleData),
      { botAppId: 'bot_zod', ownerUserId: 'u_zod' }, '生肖运势 牛 今日')
    const normal = await RC.userModuleMenuForBot(dbOf(staleData),
      { botAppId: 'bot_zod', ownerUserId: 'u_zod' }, '生肖运势 牛 今日')
    ok('M14 去掉让位判据 → 真调串被介绍页劫持，正常版则 return null（翻红）',
      !!hijack && !normal, { hijack: !!hijack, normal: !!normal }); mutations++
  }
}

;(async () => {
  runA()
  runB()
  await runC()
  await runD()
  await runE()
  await runF()
  console.log('\n=== 变异组：' + mutations + ' ===')
  console.log('\n' + (fail === 0 ? '✅ 全部通过 —— ' : '❌ 存在失败 —— ') + pass + ' passed / ' + fail + ' failed / ' + mutations + ' mutations')
  if (fail) { console.log('失败项：\n  - ' + bad.join('\n  - ')); process.exitCode = 1 }
})().catch(e => {
  console.error('[verify-zodiac-horoscope] 守卫异常:', e && e.stack)
  process.exitCode = 1
})
