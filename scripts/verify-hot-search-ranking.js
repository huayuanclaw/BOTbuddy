#!/usr/bin/env node
'use strict'
// 守卫：网络搜索热词排行（ShowAPI 313-1 / 313-2）+ 一级备用组件 + 二~四级菜单树
//       + QQ 接入 + 共享 AppKey + 与既有 hotsearch-showapi(3628-1) 零劫持。
//
// 铁律：真跑 > 正则；async 必 await 后再汇总退出；变异锚点逐字唯一且必须真的翻红；
//       缺凭据 / 上游失败 / 0 结果 / 缺 tab 一律 fail-closed，绝不编造热词；
//       官方 3 个业务参数（tab / category / country）全部在 POST 表单体（form），
//       绝不臆造第 4 参数，绝不误放 URL query，绝不内置 tab 分类清单。
//
// 分层：
//   A 源码契约：两个官方接入点 / 参数位置 / 不臆造 / 共享 AppKey / 五部件 / 接入面 / 目录排序
//   B 纯函数真跑：parseQuery / claim / 20 行菜单树 / 键盘零死链 / 不抢「热搜」
//   C 插件 run 真跑：官方返回样例两套字段、form 逐字、query 恒空、各级错误、全插件路由反证
//   D 命令库 action 真跑：备用播种 / ensureChildren 三道门控 / 启用-收回-再启用 / QQ 主菜单
//   E QQ 端到端：L1 → L2 → L3 → L4 → 真调按钮 → 插件认领 → 真跑
//   F 变异翻红（12 组）
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-hot-search-ranking.js
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')

const P = {
  manifest: 'server/plugins/hotwords-showapi/manifest.json',
  index: 'server/plugins/hotwords-showapi/index.js',
  readme: 'server/plugins/hotwords-showapi/README.md',
  notes: 'server/plugins/hotwords-showapi/data/notes.json',
  placeholder: 'server/plugins/hotwords-showapi/assets/placeholder.svg',
  recipeMf: 'server/plugins/recipe-showapi/manifest.json',
  newsMf: 'server/plugins/news-showapi/manifest.json',
  hotsearchMf: 'server/plugins/hotsearch-showapi/manifest.json',
  hotsearchIndex: 'server/plugins/hotsearch-showapi/index.js',
  creds: 'server/src/pluginCredentials.js',
  cmds: 'server/src/actions/commands.js',
  reply: 'server/src/replyCatalog.js',
  module: 'server/src/data/hotWordsModule.js',
  menu: 'server/src/data/menuCatalog.js',
  hsGuard: 'scripts/verify-plugin-horoscope-showapi.js',
  hpGuard: 'scripts/verify-plugin-horoscope-pairing-showapi.js',
  zodGuard: 'scripts/verify-zodiac-horoscope.js'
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

// ── mock coll（与 verify-zodiac-horoscope / verify-poison-chicken-soup 同口径）──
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

const SCOPE = { ownerUserId: 'u_hw', botAppId: 'bot_hw' }
const USER = { uid: 'u_hw', botAppId: 'bot_hw' }

const ENTRY = require(path.join(ROOT, P.index))
const HW = require(path.join(ROOT, P.module))
const MENU = require(path.join(ROOT, P.menu))
const RC = require(path.join(ROOT, P.reply))
const RT = require(path.join(ROOT, 'server/src/pluginRuntime.js'))
const MF = JSON.parse(SRC.manifest)
const NOTES = JSON.parse(SRC.notes)
const CREDS = require(path.join(ROOT, P.creds))

// 官方 313-1 / 313-2 返回样例（逐字取自官方页面）
const CAT_BODY = {
  ret: [{
    category: ['全部类型', '都市', '玄幻', '奇幻', '历史', '科幻', '军事', '游戏', '武侠', '现代言情', '古代言情', '幻想言情', '青春'],
    tab: 'novel'
  }],
  ret_code: 0
}
const RANK_BODY = {
  list: [
    { level: '22244', name: '驴友瀑降不幸身亡', num: '1', trend: 'up' },
    { level: '3566', name: '女司机掰断方向盘', num: '2', trend: 'up' }
  ],
  ret_code: 0
}
const RES_ID = 'ce135f6739294c63be0c021b76b6fbff'
function envelope(body, code, err) {
  return {
    showapi_res_code: code === undefined ? 0 : code,
    showapi_res_error: err === undefined ? '' : err,
    showapi_res_id: RES_ID,
    showapi_res_body: body
  }
}
const CAT_OFFICIAL = envelope(CAT_BODY)
const RANK_OFFICIAL = envelope(RANK_BODY)
function ctxOf(responder) {
  const calls = []
  return { calls, log: () => {}, requestJson: async spec => { calls.push(spec); return responder(spec) } }
}
const okResponder = data => () => ({ ok: true, data, statusCode: 200, bytes: 100, ms: 12 })

/* ═════════════ A. 源码契约 ═════════════ */
function runA() {
  section('A. 源码契约（官方 2 接入点 / 参数在 form / 不臆造 / 共享 AppKey / 接入面）')
  const info = RT.inspectPlugin(null, 'hotwords-showapi')
  ok('A1 插件五部件齐全，inspectPlugin = ready（manifest / index / README / notes / placeholder）',
    info.state === 'ready' && info.hasReadme && info.placeholderExists &&
    fs.existsSync(path.join(ROOT, P.manifest)) && fs.existsSync(path.join(ROOT, P.index)) &&
    fs.existsSync(path.join(ROOT, P.readme)) && fs.existsSync(path.join(ROOT, P.notes)) &&
    fs.existsSync(path.join(ROOT, P.placeholder)), info.state)

  ok('A2 manifest 逐字：id / apiVersion=1 / schema=hotwords/v1 / 两个官方路径白名单 / 10s 超时 / 共用凭据 / qq.claim',
    MF.id === 'hotwords-showapi' && MF.apiVersion === 1 && MF.output.schema === 'hotwords/v1' &&
    MF.output.cardCover === false &&
    JSON.stringify(MF.network.allowPaths) === '["/313-1","/313-2"]' &&
    MF.network.host === 'route.showapi.com' && MF.network.allowHosts.length === 1 &&
    MF.network.credential === 'showapiAppKey' && MF.network.timeoutMs === 10000 &&
    MF.qq.enabled === true && MF.qq.claim === true, MF.network)

  ok('A3 官方参数口径逐字：/313-1 零业务参数；/313-2 只有 tab(必填)/category/country 三个且在 requestBody 表单体',
    has(MF.config.officialParams, '/313-1 无业务参数') &&
    has(MF.config.officialParams, 'tab(必填') &&
    has(MF.config.officialParams, 'category(可选') &&
    has(MF.config.officialParams, 'country(可选') &&
    has(MF.config.notQueryParams, 'requestBody') && has(MF.config.notQueryParams, '一律走 form') &&
    has(SRC.index, 'form: q.form, query: {}'), MF.config.officialParams)

  ok('A4 不臆造：官方未公布完整 tab 枚举，realtime/novel/star/game 只是文档示例值，必须真调 313-1',
    has(MF.config.noFabricatedParams, '未公布完整 tab 枚举') &&
    has(MF.config.noFabricatedParams, '示例值') &&
    has(SRC.readme, '分类清单没有公布枚举') &&
    has(SRC.readme, '官方示例值') &&
    has(HW.HONEST_NOTE, '未公布完整 tab 分类清单'))

  ok('A5 country 文档不一致如实标注（313-1 schema 只声明 tab/category，只在真给时才逐字展示）',
    has(MF.config.countryDocGap, '只声明 tab 与 category') &&
    has(SRC.index, 'Array.isArray(o.country)') &&
    has(SRC.readme, '`country` 的文档不一致'))

  ok('A6 不歧义 / tab 必填：强制「子类=」「地区=」显式前缀，缺省只给引导、绝不默认 realtime',
    has(MF.config.noAmbiguity, '「子类=」「地区=」显式前缀') &&
    has(MF.config.noAmbiguity, '绝不默认 realtime') &&
    has(SRC.index, "error: 'HW_NO_TAB'") &&
    has(SRC.index, '绝不默认猜一个 tab'))

  ok('A7 README 逐字写明官方 2 接入点、3 参数、每日更新两次、返回字段 level/name/num/trend 与 ret_code',
    has(SRC.readme, '每日更新两次') && has(SRC.readme, '`/313-1`') && has(SRC.readme, '`/313-2`') &&
    has(SRC.readme, '`level`') && has(SRC.readme, '`name`') && has(SRC.readme, '`num`') &&
    has(SRC.readme, 'up 为升 / down 为降低 / same 为持平') &&
    has(MF.config.officialBody, 'ret_code'))

  ok('A8 README 明确与既有 hotsearch-showapi(3628-1) 是两套接口、触发词互不干扰',
    has(SRC.readme, '与既有 `hotsearch-showapi`（3628-1）的关系') &&
    has(SRC.readme, '只用「热词」') && has(SRC.readme, '热搜 / 热榜') &&
    has(SRC.readme, 'verify-plugin-hotsearch-showapi.js') && has(SRC.hotsearchMf, '/3628-1'))

  ok('A9 notes.json 显式声明不内置热词 / 不内置分类清单（两个空数组）',
    Array.isArray(NOTES.builtinWords) && NOTES.builtinWords.length === 0 &&
    Array.isArray(NOTES.builtinTabs) && NOTES.builtinTabs.length === 0 &&
    has(NOTES.principle, '不臆造参数') && has(NOTES.note, '不内置'))

  ok('A10 共享 AppKey：CREDENTIALS 仍只有 1 项，未新增凭据字段 / 服务卡，文案含 hotwords-showapi',
    CREDS.ALL_KEYS.length === 1 && CREDS.ALL_KEYS[0] === 'showapiAppKey' &&
    has(SRC.creds, 'hotwords-showapi') && has(SRC.creds, '网络搜索热词排行 313') &&
    has(SRC.creds, '未新增任何凭据字段或服务卡'), CREDS.ALL_KEYS)

  ok('A11 commands.js 接入：require 模块真源 + command/list 半生成态自愈 + 一级模板库备用卡播种',
    has(SRC.cmds, "const hotWords = require('../data/hotWordsModule')") &&
    has(SRC.cmds, 'await hotWords.ensureChildren(coll, s)') &&
    has(SRC.cmds, '/* HOT_WORDS_SEED_START */') && has(SRC.cmds, '/* HOT_WORDS_SEED_END */') &&
    has(SRC.cmds, 'const hid = hotWords.STANDBY_ID') &&
    has(SRC.cmds, 'sourceType: \'standby\''))

  ok('A12 replyCatalog.js 接入：require + 按 STANDBY_ID 第四分派 + 半生成态只读兜底',
    has(SRC.reply, "const hotWords = require('./data/hotWordsModule')") &&
    has(SRC.reply, 'hotWords.STANDBY_ID ? hotWords.isTopLevel') &&
    has(SRC.reply, 'hotWords.spec.commands.filter(hotWords.isTopLevel)') &&
    has(SRC.reply, '网络热词榜「半生成态」只读兜底'))

  const dirs = fs.readdirSync(path.join(ROOT, 'server/plugins')).filter(x => /-showapi$/.test(x)).sort()
  ok('A13 两个星座守卫 + 生肖守卫的插件目录清单已同步 15 个，且 hotwords 严格排在 hotsearch 之后（不抢认领）',
    has(SRC.hsGuard, "'hotwords-showapi'") && has(SRC.hpGuard, "'hotwords-showapi'") &&
    has(SRC.zodGuard, "dirs.length === 15") &&
    dirs.length === 15 && dirs.indexOf('hotsearch-showapi') < dirs.indexOf('hotwords-showapi') &&
    dirs[dirs.length - 1] === 'zodiac-horoscope-showapi', dirs)

  ok('A14 一级备用组件真源：id / 名称 / 补齐标记 / 三道门控 / 20 行菜单 / 模块名不含「热搜 / 热榜」',
    HW.STANDBY_ID === 'menu_hot_words' && HW.MODULE_NAME === '📈 热词趋势馆' &&
    HW.SEEDED_TYPE === 'hot_words_children_seeded' &&
    !/热搜|热榜/.test(HW.MODULE_NAME) &&
    HW.spec.commands.length === 20 &&
    has(SRC.module, 'module-not-active') && has(SRC.module, 'already-seeded') &&
    has(SRC.module, 'already-present') && has(SRC.module, "'hot-words-child'"))

  ok('A15 index.js 零明文凭据 / 零自行联网 / 零文档外参数，官方路径常量逐字',
    has(SRC.index, "const PATH_CATEGORIES = '/313-1'") &&
    has(SRC.index, "const PATH_RANKING = '/313-2'") &&
    has(SRC.index, "const CREDENTIAL = 'showapiAppKey'") &&
    !/\bfetch\s*\(/.test(SRC.index) &&
    !/require\(['"](?:http|https|node-fetch)/.test(SRC.index) &&
    !/appKey\s*=\s*['"][A-Za-z0-9]{8,}/.test(SRC.index) &&
    !/\btopic\s*:/.test(SRC.index))

  ok('A16 运行时校验：state=ready、双路径白名单、10s 超时、cardCover=false（官方无 URL / 图源字段）',
    info.state === 'ready' && info.network.enabled === true &&
    JSON.stringify(info.network.allowPaths) === '["/313-1","/313-2"]' &&
    info.network.timeoutMs === 10000 && info.output.cardCover === false, info.network)
}

/* ═════════════ B. 纯函数真跑 ═════════════ */
function runB() {
  section('B. parseQuery / claim / 20 行菜单树 / 键盘零死链 / 不抢「热搜」')
  ok('B1 分类查询 5 种写法全部解析为 /313-1 + form 恒空',
    ENTRY.CATEGORY_WORDS.every(w => {
      const q = ENTRY.parseQuery(w)
      return q.mode === 'categories' && q.path === '/313-1' && Object.keys(q.form).length === 0 && !q.error
    }), ENTRY.CATEGORY_WORDS)

  ok('B2 榜单 tab 逐字：热词榜 / 热词 两种前缀，form 只含 tab',
    JSON.stringify(ENTRY.parseQuery('热词榜 realtime').form) === '{"tab":"realtime"}' &&
    ENTRY.parseQuery('热词 novel').form.tab === 'novel' &&
    ENTRY.parseQuery('热词榜 star').path === '/313-2')

  ok('B3 子类 / 地区显式前缀逐字映射官方参数名 category / country',
    JSON.stringify(ENTRY.parseQuery('热词榜 novel 子类=都市').form) === '{"tab":"novel","category":"都市"}' &&
    JSON.stringify(ENTRY.parseQuery('热词榜 realtime 地区=中国').form) === '{"tab":"realtime","country":"中国"}')

  ok('B4 三参数齐发：键集合逐字为 tab/category/country，无第五参数',
    Object.keys(ENTRY.parseQuery('热词榜 novel 子类=都市 地区=中国').form).sort().join(',') === 'category,country,tab')

  ok('B5 tab 必填：无 tab → HW_NO_TAB 且 path 不产生请求参数（默认不猜 realtime）',
    ENTRY.parseQuery('热词榜').error === 'HW_NO_TAB' && ENTRY.parseQuery('热词').error === 'HW_NO_TAB' &&
    !has(ENTRY.parseQuery('热词榜').message, 'realtime 榜'))

  ok('B6 歧义 / 非法 tab 一律拒绝：多个 token 或汉字 tab 不按位置猜，也不默认 tab',
    ENTRY.parseQuery('热词榜 novel 都市').error === 'HW_BAD_TAB' &&
    ENTRY.parseQuery('热词榜 小说').error === 'HW_BAD_TAB' &&
    ENTRY.parseQuery('热词榜 novel 子类=').error === 'HW_BAD_TAB')

  ok('B7 claim 对「热搜 / 热榜」家族全部放行（既有 3628 插件 E1/E3/E4 契约）',
    ['热搜', '微博热搜', '热搜榜', '今日热搜', '头条热榜', '热搜 第一', '热词榜 微博热搜'].every(t => ENTRY.claim(t) === false) &&
    has(SRC.index, 'const STOP_RE') && /热搜\|热榜/.test(String(ENTRY.STOP_RE)))

  ok('B8 claim 对模块名、闲聊与其它在线插件业务词全部放行（零劫持）',
    [HW.MODULE_NAME, '你好', '今天天气不错', '白羊座', '生肖运势 鼠 今日', '毒鸡汤 职场',
      '查黄历 2026-02-11', '静夜思', '红烧肉', '藏头 易源数据'].every(t => ENTRY.claim(t) === false))

  ok('B9 claim 对本模块全部真调串为 true，且 explicit 失败时 decline=false（如实告知）',
    ['热词分类', '热词榜 realtime', '热词 novel 子类=都市', '热词榜'].every(t => ENTRY.claim(t) === true))

  const cmds = HW.spec.commands
  const l2 = cmds.filter(HW.isTopLevel)
  const l3 = cmds.filter(c => c.parent === '分类榜单')
  const l4 = cmds.filter(c => /·/.test(c.name))
  ok('B10 菜单树 20 行：L2:4 / L3:4 / L4:12，parent 链零孤儿，data === name',
    cmds.length === 20 && l2.length === 4 && l3.length === 4 && l4.length === 12 &&
    cmds.every(c => c.data === c.name) &&
    cmds.every(c => !c.parent || cmds.some(x => x.name === c.parent)) &&
    l2.map(c => c.name).join(',') === '分类清单,分类榜单,子类与地区,玩法说明',
    { total: cmds.length, l2: l2.length, l3: l3.length, l4: l4.length })

  const names = new Set(cmds.map(c => c.name))
  const truthy = cmds.reduce((a, c) => a.concat(flatKb(c.keyboard).filter(b => b.enter !== false)), [])
  const calls = truthy.filter(b => ENTRY.claim(b.data))
  ok('B11 真调按钮刻意不建同名 custom_command，且全部 enter:true（QQ 才落到插件认领）',
    calls.length >= 6 && calls.every(b => !names.has(b.data) && b.enter === true) &&
    calls.some(b => b.data === '热词分类') && calls.some(b => b.data === '热词榜 realtime') &&
    calls.some(b => b.data === '热词榜 novel') && calls.some(b => b.data === '热词榜 star') &&
    calls.some(b => b.data === '热词榜 game'), calls.map(b => b.data))

  const prefixes = cmds.reduce((a, c) => a.concat(flatKb(c.keyboard).filter(b => b.enter === false)), [])
  ok('B12 前缀按钮全部 enter:false 且 data 以「热词榜」开头（用户补参数后发送，零会话状态）',
    prefixes.length >= 6 && prefixes.every(b => /^热词榜/.test(b.data) && !names.has(b.data)),
    prefixes.map(b => b.data))

  const dead = truthy.filter(b => b.data !== HW.MODULE_NAME && !names.has(b.data) && !ENTRY.claim(b.data))
  ok('B13 键盘零死链：所有非前缀按钮要么是目录同名行、要么回到模块、要么是插件真调串',
    dead.length === 0, dead.map(b => b.data))

  ok('B14 官方示例 tab 页明确标注「示例值 / 不保证可用」，玩法说明写明与 3628 的区别',
    has(cmds.find(c => c.name === '示例主分类·示例·实时').reply, '示例值') &&
    has(cmds.find(c => c.name === '示例主分类').reply, '不是官方公布的分类清单') &&
    has(HW.HELP_TEXT, '每日更新两次') && has(HW.HELP_TEXT, '3628-1') &&
    has(HW.HELP_TEXT, '不内置任何热词') && has(HW.HELP_TEXT, '绝不默认猜一个'))
}

/* ═════════════ C. 插件 run 真跑 ═════════════ */
async function runC() {
  section('C. 插件 run 真跑（官方返回样例 / form 逐字 / query 恒空 / 失败链 / 全插件路由反证）')
  {
    const c = ctxOf(okResponder(CAT_OFFICIAL))
    const r = await ENTRY.run({ query: '热词分类' }, c)
    ok('C1 /313-1 分类查询：form 恒空、query 恒空、返回上游 ret 的 tab 与 13 个子类别',
      r.ok && c.calls.length === 1 && c.calls[0].path === '/313-1' &&
      Object.keys(c.calls[0].form).length === 0 && Object.keys(c.calls[0].query).length === 0 &&
      r.data.mode === 'categories' && r.data.total === 1 && r.data.items[0].tab === 'novel' &&
      r.data.items[0].category.length === 13, c.calls[0])
  }
  {
    const c = ctxOf(okResponder(CAT_OFFICIAL))
    const r = await ENTRY.run({ query: '热词分类' }, c)
    ok('C2 分类回复逐字含 novel / 子类别 / res_id 来源 / 每日两次，且正文不再有反引号与接口编号',
      // 2026-11-15 展示净化：分类标识仍是上游真值，但不再渲染成代码，也不显示 /313-1。
      r.ok && has(r.data.replyText, 'novel') && !has(r.data.replyText, '`novel`') &&
      has(r.data.replyText, '全部类型 / 都市') &&
      has(r.data.sources[0].note, RES_ID) && !has(r.data.replyText, '/313-1') &&
      has(r.data.replyText, '每日更新两次') && has(r.data.sources[1].path, '313.yaml'))
  }
  {
    const c = ctxOf(okResponder(RANK_OFFICIAL))
    const r = await ENTRY.run({ query: '热词榜 realtime' }, c)
    ok('C3 /313-2 热词榜：form 逐字 {tab}、query 恒空，逐字回 num/name/level/trend 四字段',
      r.ok && c.calls[0].path === '/313-2' &&
      Object.keys(c.calls[0].form).sort().join(',') === 'tab' &&
      c.calls[0].form.tab === 'realtime' && Object.keys(c.calls[0].query).length === 0 &&
      r.data.mode === 'ranking' && r.data.total === 2 &&
      r.data.items[0].num === '1' && r.data.items[0].name === '驴友瀑降不幸身亡' &&
      r.data.items[0].level === '22244' && r.data.items[0].trend === 'up', c.calls[0].form)
  }
  {
    const c = ctxOf(okResponder(RANK_OFFICIAL))
    const r = await ENTRY.run({ query: '热词榜 realtime' }, c)
    ok('C4 榜单回复逐字含官方示例词 / 热度 / up / 官方趋势图例 / 来源 res_id，无裸 URL',
      r.ok && has(r.data.replyText, '驴友瀑降不幸身亡') && has(r.data.replyText, '热度 22244') &&
      has(r.data.replyText, '趋势 up') && has(r.data.replyText, 'up=升 / down=降低 / same=持平') &&
      has(r.data.sources[0].note, RES_ID) && !has(r.data.replyText, 'http://') && !has(r.data.replyText, 'https://'))
  }
  {
    const c1 = ctxOf(okResponder(RANK_OFFICIAL))
    await ENTRY.run({ query: '热词榜 novel 子类=都市' }, c1)
    const c2 = ctxOf(okResponder(RANK_OFFICIAL))
    await ENTRY.run({ query: '热词榜 realtime 地区=中国' }, c2)
    const c3 = ctxOf(okResponder(RANK_OFFICIAL))
    await ENTRY.run({ query: '热词榜 novel 子类=都市 地区=中国' }, c3)
    ok('C5 三个可选组合的 form 键集合逐字（category / country 各就各位，绝不按位置猜）',
      JSON.stringify(c1.calls[0].form) === '{"tab":"novel","category":"都市"}' &&
      JSON.stringify(c2.calls[0].form) === '{"tab":"realtime","country":"中国"}' &&
      Object.keys(c3.calls[0].form).sort().join(',') === 'category,country,tab' &&
      [c1, c2, c3].every(x => Object.keys(x.calls[0].query).length === 0))
  }
  {
    const c = ctxOf(okResponder(RANK_OFFICIAL))
    const r = await ENTRY.run({ query: '热词榜' }, c)
    ok('C6 无 tab → 不联网、不消耗 API，只回引导（fail-closed）',
      !r.ok && r.error.code === 'HW_NO_TAB' && c.calls.length === 0)
  }
  {
    const cases = [
      ['业务 ret_code=-1', envelope({ ret_code: -1, remark: '服务繁忙' }), 'SHOWAPI_BUSINESS'],
      ['系统级错误', envelope(CAT_BODY, -1, 'appKey 无效'), 'SHOWAPI_RES_CODE'],
      ['list 空', envelope({ list: [], ret_code: 0 }), 'HW_NO_RANKING'],
      ['ret 空', envelope({ ret: [], ret_code: 0 }), 'HW_NO_CATEGORY']
    ]
    let good = 0
    for (const [label, data, code] of cases) {
      const q = label === 'ret 空' ? '热词分类' : '热词榜 realtime'
      const c = ctxOf(okResponder(data))
      const r = await ENTRY.run({ query: q }, c)
      if (!r.ok && r.error.code === code && c.calls.length === 1) good++
    }
    const cCred = ctxOf(() => ({ ok: false, error: { code: 'SHOWAPI_CREDENTIAL_MISSING', message: '尚未配置在线数据源凭据' } }))
    const rCred = await ENTRY.run({ query: '热词榜 realtime' }, cCred)
    const cThrow = { calls: [], log: () => {}, requestJson: async s => { cThrow.calls.push(s); throw new Error('timeout') } }
    const rThrow = await ENTRY.run({ query: '热词榜 realtime' }, cThrow)
    const rNo = await ENTRY.run({ query: '热词榜 realtime' }, {})
    ok('C7 失败链全 fail-closed：业务/系统错误、0 结果、缺凭据、请求异常、无受控通道，绝不编造热词',
      good === 4 && !rCred.ok && rCred.error.code === 'SHOWAPI_CREDENTIAL_MISSING' &&
      !has(String(rCred.error.message), '演示') && !rThrow.ok && rThrow.error.code === 'HW_REQUEST_ERROR' &&
      !rNo.ok && rNo.error.code === 'HTTP_NOT_AVAILABLE', { good, cred: rCred.error, thr: rThrow.error })
  }
  {
    const c = ctxOf(okResponder(envelope({ list: [{ name: '上游只给了词' }], ret_code: 0 })))
    const r = await ENTRY.run({ query: '热词榜 realtime' }, c)
    ok('C8 上游缺 num / level / trend → 逐字标「上游未提供」，绝不补占位数值或排名',
      r.ok && r.data.items[0].num === '' && r.data.items[0].level === '' && r.data.items[0].trend === '' &&
      has(r.data.replyText, '（上游未提供）'))
  }
  {
    const c = ctxOf(okResponder(envelope({ ret: [{ tab: 'game', category: ['单机游戏'], country: ['中国', '日本'] }], ret_code: 0 })))
    const r = await ENTRY.run({ query: '热词分类' }, c)
    ok('C9 country 文档不一致的容错：上游真给数组才逐字展示，不伪造结构',
      r.ok && r.data.items[0].country.length === 2 && has(r.data.replyText, '中国 / 日本'))
  }
  {
    const scan = RT.scanPlugins()
    const claimFirst = async t => {
      for (const p of scan.plugins) {
        const c = await RT.claimPlugin(null, p.id, t, {
          disabled: false,
          http: { requestJson: async () => ({ ok: true, data: {} }) },
          credentialFor: async () => 'KEY'
        })
        if (c && c.claimed) return p.id
      }
      return '(none)'
    }
    const firsts = []
    for (const t of ['热词分类', '热词榜 realtime', '热词 novel 子类=都市']) firsts.push(await claimFirst(t))
    const legacy = await claimFirst('热搜')
    const legacy2 = await claimFirst('微博热搜')
    ok('C10 全插件路由反证：3 条热词指令只被 hotwords-showapi 认领；「热搜」仍归既有 hotsearch-showapi',
      firsts.every(x => x === 'hotwords-showapi') && legacy === 'hotsearch-showapi' &&
      legacy2 === 'hotsearch-showapi' && scan.errorCount === 0 && scan.count === 15,
      { firsts, legacy, legacy2, count: scan.count })
  }
}

/* ═════════════ D. 命令库 action 真跑 ═════════════ */
async function runD() {
  section('D. 命令库真跑（备用播种 / 三道门控 / 启用-收回-再启用 / QQ 主菜单）')
  {
    const store = makeStore()
    const H = loadCmds(SRC.cmds)
    const call = (a, p) => H[a]({ payload: p || {}, user: USER, coll: store.col })
    const lt = await call('command/list_module_templates')
    const tpl = (store.data['bot_module_templates'] || []).find(t => t.id === HW.STANDBY_ID)
    ok('D1 list_module_templates 在一级模板库播下 menu_hot_words 备用卡（含 20 行分级命令）',
      lt.ok && !!tpl && tpl.sourceType === 'standby' && tpl.name === HW.spec.name &&
      (tpl.commands || []).length === 20 && (tpl.commands || []).some(c => c.parent === '分类榜单') &&
      (tpl.commands || []).every(c => c.data === c.name))

    const again = await call('command/list_module_templates')
    ok('D2 二次读取不重复播种（幂等）',
      again.ok && (store.data['bot_module_templates'] || []).filter(t => t.id === HW.STANDBY_ID).length === 1)
  }
  {
    const store = makeStore()
    const a1 = await HW.ensureChildren(store.col, SCOPE)
    ok('D3 门控①：模块未激活 → 零写入', a1.added === 0 && a1.reason === 'module-not-active')

    store.col('bot_modules').insertOne({ ...SCOPE, id: HW.STANDBY_ID, name: HW.spec.name, enabled: true })
    const a2 = await HW.ensureChildren(store.col, SCOPE)
    ok('D4 门控②：激活 + 0 行 → 补齐 20 行二~四级命令 + 落一条标记',
      a2.added === 20 && (store.data['custom_commands'] || []).length === 20 &&
      (store.data['bot_config'] || []).filter(d => d.type === HW.SEEDED_TYPE).length === 1 &&
      (store.data['custom_commands'] || []).every(c => c.sourceType === 'hot-words-child' && c.parent !== undefined))

    const a3 = await HW.ensureChildren(store.col, SCOPE)
    ok('D5 门控③：已有标记 → 二次运行零动作（幂等、不复活）',
      a3.added === 0 && a3.reason === 'already-seeded' && (store.data['custom_commands'] || []).length === 20)

    const store2 = makeStore()
    store2.col('bot_modules').insertOne({ ...SCOPE, id: HW.STANDBY_ID, enabled: true })
    store2.col('custom_commands').insertOne({ ...SCOPE, module: HW.STANDBY_ID, name: '我自己建的', banked: true, enabled: false })
    const a4 = await HW.ensureChildren(store2.col, SCOPE)
    ok('D6 已有任何原始行（含 banked / 停用）→ 只落标记，绝不覆盖用户数据',
      a4.added === 0 && a4.reason === 'already-present' && (store2.data['custom_commands'] || []).length === 1)
  }
  {
    const store = makeStore()
    const H = loadCmds(SRC.cmds)
    const call = (a, p) => H[a]({ payload: p || {}, user: USER, coll: store.col })
    await call('command/list_module_templates')
    const act = await call('command/template_activate', { id: HW.STANDBY_ID })
    const mod = (store.data['bot_modules'] || []).find(m => m.id === HW.STANDBY_ID)
    const oc = (store.data['bot_config'] || []).find(d => d.type === 'command_order_override') || {}
    ok('D7 启用备用组件 → bot_modules 激活 + 20 行进 custom_commands + 进 moduleOrder',
      act.ok && mod && mod.enabled === true &&
      (store.data['custom_commands'] || []).filter(c => c.module === HW.STANDBY_ID).length === 20 &&
      (oc.moduleOrder || []).indexOf(HW.STANDBY_ID) >= 0)

    const bank = await call('command/template_bank', { id: HW.STANDBY_ID })
    const tpl = (store.data['bot_module_templates'] || []).find(t => t.sourceId === HW.STANDBY_ID)
    ok('D8 收回为备用 → 模块/命令清除 + 模板重建且完整保留 data（状态可回退）',
      bank.ok && !(store.data['bot_modules'] || []).find(m => m.id === HW.STANDBY_ID) &&
      (store.data['custom_commands'] || []).filter(c => c.module === HW.STANDBY_ID).length === 0 &&
      !!tpl && (tpl.commands || []).length === 20 && (tpl.commands || []).every(c => c.data === c.name))

    const act2 = await call('command/template_activate', { id: tpl.id })
    ok('D9 再启用 → 20 行按钮触发串仍在，四级下钻不断裂',
      act2.ok && (store.data['custom_commands'] || []).filter(c => c.module === HW.STANDBY_ID).length === 20 &&
      (store.data['custom_commands'] || []).every(c => c.data === c.name))
  }
  {
    const kb = MENU.mainMenuKeyboardForOrder([HW.STANDBY_ID], [], [
      { id: HW.STANDBY_ID, name: HW.spec.name, icon: HW.spec.icon }
    ])
    const buttons = flatKb(kb)
    ok('D10 激活的用户模块进 QQ 主菜单（16 钮），按钮 data 为模块名且不含「热搜 / 热榜」',
      buttons.length === 16 && !!buttons.find(b => has(b.label, '热词趋势馆') && b.data === HW.spec.name) &&
      !/热搜|热榜/.test(HW.MODULE_NAME), buttons.map(b => b.label).join('|'))
  }
}

/* ═════════════ E. QQ 端到端 ═════════════ */
function eData() {
  return {
    bot_config: [{ ...SCOPE, type: 'command_order_override' }],
    bot_modules: [{ ...SCOPE, id: HW.STANDBY_ID, name: HW.spec.name, icon: HW.spec.icon, desc: HW.spec.desc, enabled: true }],
    custom_commands: HW.spec.commands.map((c, i) => ({
      ...SCOPE, id: 'cc_hw_' + i, module: HW.STANDBY_ID, name: c.name, label: c.label,
      data: c.data, reply: c.reply, keyboard: c.keyboard, parent: c.parent, enabled: true
    }))
  }
}
async function runE() {
  section('E. QQ 端到端（L1 → L2 → L3 → L4 → 真调按钮 → 插件认领 → 真跑）')
  const data = eData()
  const db = dbOf(data)
  const ctx = { botAppId: 'bot_hw', ownerUserId: 'u_hw' }

  const l2 = await RC.userModuleMenuForBot(db, ctx, HW.spec.name)
  const l2b = flatKb(l2 && l2.keyboard)
  ok('E1 点一级「📈 热词趋势馆」→ L2 子菜单只出 4 个顶层按钮（20 行不平铺）',
    !!(l2 && l2._source === 'user_module') && l2b.length === 4 &&
    l2b.map(b => b.data).join(',') === '分类清单,分类榜单,子类与地区,玩法说明', l2b.map(b => b.label))

  const emptyData = {
    bot_config: [{ ...SCOPE, type: 'command_order_override' }],
    bot_modules: [{ ...SCOPE, id: HW.STANDBY_ID, name: HW.spec.name, enabled: true }],
    custom_commands: []
  }
  const l2Empty = await RC.userModuleMenuForBot(dbOf(emptyData), ctx, HW.spec.name)
  ok('E2 半生成态（0 行）只读兜底也只出 4 个顶层按钮，零写入零编造',
    !!l2Empty && flatKb(l2Empty.keyboard).length === 4 && emptyData.custom_commands.length === 0)

  const tL2 = await RC.lookupTemplate(db, '分类榜单', ctx)
  const bL2 = flatKb(tL2 && tL2.keyboard)
  ok('E3 点 L2「分类榜单」→ 命中同名行，出 L3 四组按钮，正文写明官方 3 参数',
    !!tL2 && tL2._source === 'custom_command' &&
    ['示例主分类', '自定义查询', '子类筛选', '地区筛选'].every(n => bL2.some(b => b.data === n)) &&
    has(tL2.content, '`tab`') && has(tL2.content, '`category`') && has(tL2.content, '`country`'))

  const tL3 = await RC.lookupTemplate(db, '示例主分类', ctx)
  const bL3 = flatKb(tL3 && tL3.keyboard)
  ok('E4 点 L3「示例主分类」→ 出 L4 三页（层级真实到第四级）',
    !!tL3 && ['示例主分类·示例·实时', '示例主分类·示例·小说', '示例主分类·示例·星娱游戏']
      .every(n => bL3.some(b => b.data === n)))

  const tL4 = await RC.lookupTemplate(db, '示例主分类·示例·实时', ctx)
  const bL4 = flatKb(tL4 && tL4.keyboard)
  const callBtns = bL4.filter(b => ENTRY.claim(b.data) && b.enter !== false)
  ok('E5 点 L4「示例·实时」→ 出 enter:true 真调按钮，页面逐字写明示例值、不保证可用',
    !!tL4 && callBtns.length === 1 && callBtns[0].data === '热词榜 realtime' &&
    callBtns[0].enter === true && has(tL4.content, '示例值') && has(tL4.content, '不保证当前可用'))

  const tNone = await RC.lookupTemplate(db, RC.normalize(callBtns[0].data), ctx)
  ok('E6 最终触发串不会被模板链误命中（落到插件认领链路）', !tNone)
  ok('E7 最终触发串被 hotwords-showapi 真认领 → form 逐字 {tab:realtime}、query 恒空',
    ENTRY.claim(callBtns[0].data) === true &&
    JSON.stringify(ENTRY.parseQuery(callBtns[0].data).form) === '{"tab":"realtime"}' &&
    ENTRY.parseQuery(callBtns[0].data).path === '/313-2')

  const cE = ctxOf(okResponder(RANK_OFFICIAL))
  const rE = await ENTRY.run({ text: callBtns[0].data }, cE)
  ok('E8 端到端真跑：从 L4 按钮出发 → /313-2 + form 只 tab → 回上游真实热词与趋势',
    rE.ok && rE.data.total === 2 && has(rE.data.replyText, '驴友瀑降不幸身亡') &&
    has(rE.data.replyText, '趋势 up') && cE.calls[0].path === '/313-2' &&
    Object.keys(cE.calls[0].form).sort().join(',') === 'tab' &&
    Object.keys(cE.calls[0].query).length === 0)

  const tCat = await RC.lookupTemplate(db, '分类清单', ctx)
  const catCalls = flatKb(tCat && tCat.keyboard).filter(b => ENTRY.claim(b.data) && b.enter !== false)
  const tSub = await RC.lookupTemplate(db, '子类与地区', ctx)
  const subPrefix = flatKb(tSub && tSub.keyboard).filter(b => b.enter === false)
  ok('E9 「分类清单」页真调「热词分类」闭环；「子类与地区」页给两个 enter:false 显式前缀',
    !!tCat && catCalls.length === 1 && catCalls[0].data === '热词分类' &&
    ENTRY.parseQuery(catCalls[0].data).path === '/313-1' &&
    !!(await RC.lookupTemplate(db, RC.normalize(catCalls[0].data), ctx)) === false &&
    subPrefix.length === 2 && subPrefix.some(b => has(b.data, '子类=')) &&
    subPrefix.some(b => has(b.data, '地区=')))

  const otherData = {
    bot_config: [{ ...SCOPE, type: 'command_order_override' }],
    bot_modules: [{ ...SCOPE, id: 'menu_constellation', name: '🔮 星座助手', enabled: true }],
    custom_commands: [
      { ...SCOPE, module: 'menu_constellation', name: '星座运势', label: '🔮 星座运势', data: '星座运势', enabled: true },
      { ...SCOPE, module: 'menu_constellation', name: '星座配对', label: '💞 星座配对', data: '星座配对', enabled: true }
    ]
  }
  const other = await RC.userModuleMenuForBot(dbOf(otherData), ctx, '🔮 星座助手')
  ok('E10 顶层过滤只对本模块生效，星座助手等既有用户模块一字不变',
    !!other && flatKb(other.keyboard).length === 2)
}

/* ═════════════ F. 变异翻红 ═════════════ */
async function runF() {
  section('F. 变异翻红（逐字替换后真跑，必须真的破坏特性）')
  // M1 把官方 requestBody 参数误放 URL query（与 2219 恰好相反的真实易错点）
  {
    const v = compile(replaceOnce(SRC.index,
      'form: q.form, query: {}',
      'form: {}, query: q.form',
      'M1 form 误放 query'), path.join(ROOT, P.index), {})
    const c = ctxOf(okResponder(RANK_OFFICIAL))
    await v.run({ query: '热词榜 realtime' }, c)
    ok('M1 把 tab 放进 URL query → 参数位置契约翻红',
      Object.keys(c.calls[0].form).length === 0 && c.calls[0].query.tab === 'realtime'); mutations++
  }
  // M2 臆造官方不存在的第 4 个参数
  {
    const v = compile(replaceOnce(SRC.index,
      '  const form = { tab }',
      "  const form = { tab, topic: 'hot' }",
      'M2 臆造第 4 参数'), path.join(ROOT, P.index), {})
    const c = ctxOf(okResponder(RANK_OFFICIAL))
    await v.run({ query: '热词榜 realtime' }, c)
    ok('M2 往 form 塞官方没有的 topic → 3 参数契约翻红',
      c.calls[0].form.topic === 'hot'); mutations++
  }
  // M3 缺 tab 时默认猜 realtime（官方只把 realtime 当示例）
  {
    const v = compile(replaceOnce(SRC.index,
      "      mode: 'ranking', path: PATH_RANKING, form: {}, error: 'HW_NO_TAB',",
      "      mode: 'ranking', path: PATH_RANKING, form: { tab: 'realtime' }, error: '',",
      'M3 默认猜 tab'), path.join(ROOT, P.index), {})
    const c = ctxOf(okResponder(RANK_OFFICIAL))
    const r = await v.run({ query: '热词榜' }, c)
    ok('M3 不给 tab 就默认 realtime → 必填参数 / 不臆造契约翻红',
      c.calls.length === 1 && c.calls[0].form.tab === 'realtime' && r.ok === true); mutations++
  }
  // M4 0 结果用本地编造热词兜底
  {
    const v = compile(replaceOnce(SRC.index,
      "  if (!list.length) return declineErr('HW_NO_RANKING',",
      "  if (!list.length) return { ok: true, data: { schema: SCHEMA, mode: 'ranking', total: 1, items: [{ name: '本地编造热词' }], replyText: '本地编造热词' } }; if (false) return declineErr('HW_NO_RANKING',",
      'M4 本地兜底热词'), path.join(ROOT, P.index), {})
    const r = await v.run({ query: '热词榜 realtime' }, ctxOf(okResponder(envelope({ list: [], ret_code: 0 }))))
    ok('M4 上游 0 结果时凭空出现本地热词（翻红）',
      r.ok === true && has(r.data.replyText, '本地编造热词')); mutations++
  }
  // M5 认领「热搜」→ 抢既有 hotsearch-showapi(3628-1)
  {
    const v = compile(replaceOnce(SRC.index,
      'if (STOP_RE.test(t)) return false',
      'if (false) return false',
      'M5 抢认领热搜'), path.join(ROOT, P.index), {})
    ok('M5 去掉让位词 → 混合串「热词榜 微博热搜」被新插件抢认领（零劫持契约翻红）',
      v.claim('热词榜 微博热搜') === true && ENTRY.claim('热词榜 微博热搜') === false); mutations++
  }
  // M6 模块名带「热榜」→ 一级按钮会被 3628 插件抢走
  {
    const v = compile(replaceOnce(SRC.module,
      "const MODULE_NAME = '📈 热词趋势馆'",
      "const MODULE_NAME = '📈 热搜热榜馆'",
      'M6 模块名带热榜'), path.join(ROOT, P.module), {})
    ok('M6 模块名带上「热榜」→ 既有 3628 插件会抢走一级按钮（翻红）',
      /热搜|热榜/.test(v.MODULE_NAME) &&
      require(path.join(ROOT, P.hotsearchIndex)).isHotsearchIntent(v.MODULE_NAME) === true); mutations++
  }
  // M7 isTopLevel 恒 true → QQ 子菜单平铺 20 个
  {
    const fake = compile(replaceOnce(SRC.module,
      "  return !String((cmd && cmd.parent) || '')", "  return true", 'M7 顶层过滤失效'),
      path.join(ROOT, P.module), {})
    const rcMut = compile(SRC.reply, path.join(ROOT, P.reply), { './data/hotWordsModule': fake })
    const menu = await rcMut.userModuleMenuForBot(dbOf(eData()),
      { botAppId: 'bot_hw', ownerUserId: 'u_hw' }, HW.MODULE_NAME)
    ok('M7 顶层过滤失效 → L2 子菜单把 20 行全平铺（层级判据翻红）',
      !!menu && flatKb(menu.keyboard).length > 4, menu && flatKb(menu.keyboard).length); mutations++
  }
  // M8 replyCatalog 漏掉 hotWords 分派 → L2 平铺 20 行
  {
    const mutated = replaceOnce(SRC.reply,
      "          : String(mod.id) === hotWords.STANDBY_ID ? hotWords.isTopLevel\n            : null",
      "          : null", 'M8 顶层分派漏 hotWords')
    const rcMut = compile(mutated, path.join(ROOT, P.reply), {})
    const menu = await rcMut.userModuleMenuForBot(dbOf(eData()),
      { botAppId: 'bot_hw', ownerUserId: 'u_hw' }, HW.MODULE_NAME)
    ok('M8 replyCatalog 漏掉 hotWords 分派 → L2 子菜单平铺 20 个按钮（翻红）',
      !!menu && flatKb(menu.keyboard).length > 4, menu && flatKb(menu.keyboard).length); mutations++
  }
  // M9 ensureChildren 去掉「已有行」门控 → 覆盖用户主动停用 / 入库的行
  {
    const v = compile(replaceOnce(SRC.module,
      '  if (rows.length > 0) {', '  if (false) {', 'M9 复活用户行'),
      path.join(ROOT, P.module), {})
    const store = makeStore()
    store.col('bot_modules').insertOne({ ...SCOPE, id: HW.STANDBY_ID, enabled: true })
    store.col('custom_commands').insertOne({ ...SCOPE, module: HW.STANDBY_ID, name: '我自己建的', banked: true, enabled: false })
    const r = await v.ensureChildren(store.col, SCOPE)
    ok('M9 去掉「已有行」门控 → 用户自己的行被 20 行覆盖复活（翻红）',
      r.added === 20 && (store.data['custom_commands'] || []).length === 21); mutations++
  }
  // M10 备用卡播种指向错误 id → 一级模板库没有热词备用组件
  {
    const mutated = replaceOnce(SRC.cmds,
      'const hid = hotWords.STANDBY_ID', "const hid = 'menu___mutated___'", 'M10 播种 id 被改')
    const store = makeStore()
    const H = loadCmds(mutated)
    await H['command/list_module_templates']({ payload: {}, user: USER, coll: store.col })
    ok('M10 备用卡播种 id 被改 → 一级模板库里找不到 menu_hot_words（翻红）',
      !(store.data['bot_module_templates'] || []).find(t => t.id === HW.STANDBY_ID)); mutations++
  }
  // M11 去掉 command/list 的自愈 → 半生成态永远 0 个按钮
  {
    const mutated = replaceOnce(SRC.cmds,
      "    try { await hotWords.ensureChildren(coll, s) } catch (e) { /* 自愈失败不阻断目录读取 */ }",
      "    /* mutated: skip hotWords ensureChildren */", 'M11 去掉自愈')
    const store = makeStore()
    store.col('bot_modules').insertOne({ ...SCOPE, id: HW.STANDBY_ID, name: HW.spec.name, enabled: true })
    const H = loadCmds(mutated)
    const list = await H['command/list']({ payload: {}, user: USER, coll: store.col })
    const mod = (list.data.modules || []).find(m => m.id === HW.STANDBY_ID)
    ok('M11 去掉自愈 → 半生成态一级按钮仍是 0 个按钮（特性翻红）',
      !(store.data['custom_commands'] || []).length &&
      (!mod || !(mod.commands || []).length), mod && (mod.commands || []).length); mutations++
  }
  // M12 notes.json 内置 tab 清单 → 不臆造契约翻红
  {
    const mutated = replaceOnce(SRC.notes,
      '"builtinTabs": []', '"builtinTabs": ["realtime", "novel"]', 'M12 内置分类清单')
    ok('M12 notes.json 塞进内置 tab 清单 → 不内置分类契约翻红',
      JSON.parse(mutated).builtinTabs.length === 2 && NOTES.builtinTabs.length === 0); mutations++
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
  console.error('[verify-hot-search-ranking] 守卫异常:', e && e.stack)
  process.exitCode = 1
})
