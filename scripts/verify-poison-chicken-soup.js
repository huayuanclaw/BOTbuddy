#!/usr/bin/env node
'use strict'
// 守卫：毒鸡汤（ShowAPI 2784-1）+ 一级备用组件 + 二~四级菜单树 + QQ 接入 + 共享 AppKey。
//
// 铁律：真跑 > 正则；async 必 await 后再汇总退出；变异锚点逐字唯一且必须真的翻红；
//       缺凭据 / 上游失败 / 0 结果一律 fail-closed，绝不编造金句；
//       官方 parameters 为 []、不可按主题，绝不臆造 topic / scene 等文档外请求参数。
//
// 分层：
//   A 源码契约：manifest / 官方零参数 / emposion 字段 / 共享 AppKey / 不臆造 / 五部件 / 接入面
//   B 纯函数真跑：parseQuery / claim / spec 菜单树层级与键盘零死链
//   C 插件 run 真跑：官方返回样例、form 恒空、场景词只作标签、各级错误、0 结果不编造
//   D 命令库 action 真跑：备用播种 / ensureChildren 三道门控 / 启用-收回-再启用 / QQ 主菜单
//   E QQ 端到端：L1 → L2 → L3 → L4 → 真调按钮 → 插件认领
//   F 变异翻红（6 组）
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-poison-chicken-soup.js
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')

const P = {
  manifest: 'server/plugins/poison-soup-showapi/manifest.json',
  index: 'server/plugins/poison-soup-showapi/index.js',
  readme: 'server/plugins/poison-soup-showapi/README.md',
  notes: 'server/plugins/poison-soup-showapi/data/notes.json',
  placeholder: 'server/plugins/poison-soup-showapi/assets/placeholder.svg',
  recipeMf: 'server/plugins/recipe-showapi/manifest.json',
  newsMf: 'server/plugins/news-showapi/manifest.json',
  poetryMf: 'server/plugins/poetry-showapi/manifest.json',
  acrosticMf: 'server/plugins/acrostic-showapi/manifest.json',
  creds: 'server/src/pluginCredentials.js',
  cmds: 'server/src/actions/commands.js',
  reply: 'server/src/replyCatalog.js',
  module: 'server/src/data/poisonSoupModule.js',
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

// ── mock coll（与 verify-acrostic-poem / verify-constellation-standby 同口径）──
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

const SCOPE = { ownerUserId: 'u_ps', botAppId: 'bot_ps' }
const USER = { uid: 'u_ps', botAppId: 'bot_ps' }

const ENTRY = require(path.join(ROOT, P.index))
const SOUP = require(path.join(ROOT, P.module))
const MENU = require(path.join(ROOT, P.menu))
const RC = require(path.join(ROOT, P.reply))
const MF = JSON.parse(SRC.manifest)
const RECIPE_MF = JSON.parse(SRC.recipeMf)
const NEWS_MF = JSON.parse(SRC.newsMf)
const POETRY_MF = JSON.parse(SRC.poetryMf)
const ACROSTIC_MF = JSON.parse(SRC.acrosticMf)
const CREDS = require(path.join(ROOT, P.creds))

// 官方 2784-1 返回示例（逐字取自 https://www.showapi.com/apis/poison-chicken-soup-2784）
const QUOTE = '你以为只要长得漂亮就有男生喜欢？你以为只要有了钱漂亮妹子就自己贴上来了？你以为学霸就能找到好工作？我告诉你吧，这些都是真的！'
const OFFICIAL = {
  showapi_res_code: 0, showapi_res_error: '', showapi_res_id: 'ps_ce135f6739294c63be0c021b76b6fbff',
  showapi_res_body: { ret_code: 0, remark: '', emposion: QUOTE }
}
function envelope(body, code, err) {
  return { showapi_res_code: code === undefined ? 0 : code, showapi_res_error: err === undefined ? '' : err, showapi_res_body: body }
}
function ctxOf(responder) {
  const calls = []
  return { calls, log: () => {}, requestJson: async spec => { calls.push(spec); return responder(spec) } }
}
const okResponder = data => () => ({ ok: true, data, statusCode: 200, bytes: 100, ms: 12 })

/* ═════════════ A. 源码契约 ═════════════ */
function runA() {
  section('A. 源码契约（官方零参数 / emposion / 共享 AppKey / 不臆造 / 五部件 / 接入面）')
  ok('A1 manifest 逐字核对 ShowAPI 2784-1：单接入点 / 域名白名单 / 凭据名 / 官方 5s 超时',
    MF.id === 'poison-soup-showapi' && MF.apiVersion === 1 && MF.output.schema === 'poison-soup/v1' &&
    MF.network && MF.network.enabled === true && MF.network.host === 'route.showapi.com' &&
    MF.network.allowHosts.length === 1 && MF.network.allowHosts[0] === 'route.showapi.com' &&
    MF.network.allowPaths.length === 1 && MF.network.allowPaths[0] === '/2784-1' &&
    MF.network.credential === 'showapiAppKey' && MF.network.timeoutMs === 5000 &&
    MF.network.maxBytes === 65536 && MF.qq && MF.qq.enabled === true && MF.qq.claim === true)

  ok('A2 与菜谱 / 新闻 / 诗词 / 藏头诗共用同一 AppKey，凭据层仍只有 1 个字段（无第四张卡）',
    RECIPE_MF.network.credential === 'showapiAppKey' && NEWS_MF.network.credential === 'showapiAppKey' &&
    POETRY_MF.network.credential === 'showapiAppKey' && ACROSTIC_MF.network.credential === 'showapiAppKey' &&
    CREDS.CREDENTIALS.length === 1 && CREDS.CREDENTIALS[0].key === 'showapiAppKey' &&
    CREDS.ALL_KEYS.length === 1 && has(SRC.creds, 'poison-soup-showapi') &&
    has(SRC.creds, '未新增任何凭据字段或服务卡'))

  ok('A3 官方零业务参数逐字落地：post.parameters 为 []，请求 form 恒空',
    has(SRC.index, "const PATH = '/2784-1'") && has(SRC.index, "const CREDENTIAL = 'showapiAppKey'") &&
    has(SRC.index, 'form: {}') && has(SRC.manifest, 'parameters 为 []') &&
    has(SRC.readme, '业务请求参数 | **无**') && MF.input.required === false)

  ok('A4 官方返回字段逐字：emposion（原始拼写）/ ret_code / remark / showapi_res_code',
    has(SRC.index, 'body.emposion') && has(SRC.index, 'body.ret_code') &&
    has(SRC.index, 'showapi_res_code') && has(SRC.index, 'showapi_res_id') &&
    has(SRC.manifest, 'emposion') && SRC.index.indexOf('body.emotion') < 0 &&
    has(SRC.readme, '不是 `emotion`'))

  ok('A5 不编造：金句只取上游，0 结果 / 各级错误 / 缺凭据一律 fail-closed，内置语料为空',
    has(SRC.index, 'PS_NO_TEXT') && has(SRC.index, 'SHOWAPI_RES_CODE') &&
    has(SRC.index, 'HTTP_NOT_AVAILABLE') && has(SRC.index, 'PS_REQUEST_ERROR') &&
    has(SRC.readme, '不内置语料') && has(SRC.notes, '不内置任何毒鸡汤语料') &&
    JSON.parse(SRC.notes).builtinQuotes.length === 0)

  ok('A6 「21 类痛点话题 / 每日更新 / 170 字」如实标注：不可按主题、未公布清单、建议值非硬限制',
    has(SRC.readme, '不可按主题') && has(SRC.readme, '未公布 21 类的完整清单') &&
    has(SRC.readme, '打卡引导标签') && has(SRC.readme, '不能保证返回内容命中该话题') &&
    has(SRC.readme, '建议值') && has(SRC.manifest, '绝不传 topic') &&
    has(SRC.module, '不是官方 21 类分类清单'))

  ok('A7 五部件齐备 + 运行时扫描为 ready + placeholder / README 均被识别',
    fs.existsSync(path.join(ROOT, P.readme)) && fs.existsSync(path.join(ROOT, P.notes)) &&
    fs.existsSync(path.join(ROOT, P.placeholder)) &&
    (() => {
      const info = require(path.join(ROOT, 'server/src/pluginRuntime')).inspectPlugin(null, MF.id)
      return info.state === 'ready' && info.placeholderExists === true && info.hasReadme === true
    })())

  ok('A8 命令库接入：commands.js 播种备用卡 + 半生成态自愈，均只动 menu_poison_soup',
    has(SRC.cmds, "const poisonSoup = require('../data/poisonSoupModule')") &&
    has(SRC.cmds, '/* POISON_SEED_START */') && has(SRC.cmds, '/* POISON_SEED_END */') &&
    has(SRC.cmds, 'poisonSoup.ensureChildren(coll, s)') &&
    has(SRC.cmds, 'poisonSoup.spec.commands') && SRC.cmds.indexOf('poisonSoup.ensureChildren') === SRC.cmds.lastIndexOf('poisonSoup.ensureChildren'))

  ok('A9 QQ 接入：replyCatalog 顶层过滤 / 半生成态兜底都用 poisonSoup 真源，不改网关',
    has(SRC.reply, "const poisonSoup = require('./data/poisonSoupModule')") &&
    has(SRC.reply, 'poisonSoup.isTopLevel') && has(SRC.reply, 'poisonSoup.STANDBY_ID') &&
    has(SRC.reply, 'psFallback') && has(SRC.reply, 'acrostic.isTopLevel'))

  const dirs = fs.readdirSync(path.join(ROOT, 'server/plugins')).filter(x => /-showapi$/.test(x)).sort()
  ok('A10 两个星座守卫的硬编码插件目录清单已同步新增 -showapi 插件，且排序真值一致',
    has(SRC.hsGuard, "'poison-soup-showapi'") && has(SRC.hpGuard, "'poison-soup-showapi'") &&
    dirs.indexOf('poison-soup-showapi') >= 0 &&
    dirs.indexOf('poetry-showapi') < dirs.indexOf('poison-soup-showapi') &&
    dirs.indexOf('poison-soup-showapi') < dirs.indexOf('recipe-showapi'), dirs)
}

/* ═════════════ B. 纯函数真跑 ═════════════ */
function runB() {
  section('B. parseQuery / claim / 二~四级菜单树真跑')
  const cases = [
    ['毒鸡汤', '毒鸡汤', ''],
    ['反鸡汤', '反鸡汤', ''],
    ['心灵砒霜 催婚', '心灵砒霜', '催婚'],
    ['毒一句', '毒一句', ''],
    ['暴击金句', '暴击金句', ''],
    ['来句毒鸡汤', '来句毒鸡汤', ''],
    ['再来一句毒鸡汤', '再来一句毒鸡汤', ''],
    ['毒鸡汤 职场', '毒鸡汤', '职场'],
    ['毒鸡汤，加班', '毒鸡汤', '加班']
  ]
  ok('B1 9 组触发词 → trigger / scene 逐字正确，且都带 explicit:true',
    cases.every(([t, tr, sc]) => {
      const p = ENTRY.parseQuery(t)
      return !p.error && p.trigger === tr && p.scene === sc && p.explicit === true
    }), cases.map(([t]) => [t, ENTRY.parseQuery(t)]))

  ok('B2 空输入合法（桌面插件中心可不填直接执行），但 explicit:false 不参与 QQ 认领',
    (() => { const p = ENTRY.parseQuery(''); return !p.error && p.explicit === false && p.scene === '' })() &&
    ENTRY.claim('') === false)

  const noise = ['你好', '今天天气不错', '再来一句', '鸡汤', '我想喝鸡汤', '帮我写首诗',
    SOUP.MODULE_NAME, '☠️ 毒鸡汤铺', '', '菜谱 红烧肉', '新闻 今天', '白羊座 本周',
    '毒鸡汤 白羊座', '毒鸡汤 星座', '毒鸡汤 藏头', '毒鸡汤 查诗 春望']
  ok('B3 claim 零劫持：闲聊 / 裸「再来一句」/ 一级模块名 / 其它业务词 / 12 星座全让位',
    cases.every(([t]) => ENTRY.claim(t) === true) && noise.every(t => ENTRY.claim(t) === false),
    { good: cases.filter(([t]) => ENTRY.claim(t) !== true), bad: noise.filter(t => ENTRY.claim(t) === true) })

  ok('B4 超长指令拒绝、非意图文本拒绝，均不消耗 API 额度',
    ENTRY.parseQuery('毒鸡汤 ' + '很长的场景词'.repeat(10)).error === 'PS_INPUT_TOO_LONG' &&
    ENTRY.parseQuery('随便聊点什么').error === 'PS_NO_INTENT')

  const cs = SOUP.spec.commands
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
  ok('B5 菜单树真有二级 / 三级 / 四级三层（4 / 4 / 12 行，共 20 行）',
    cs.length === 20 && dist[2] === 4 && dist[3] === 4 && dist[4] === 12, dist)

  ok('B6 行 name 全局唯一、data === name（目录按钮点击可命中同名 custom_command）',
    new Set(cs.map(c => c.name)).size === cs.length && cs.every(c => c.data === c.name))

  const dead = []
  const callBtns = []
  for (const c of cs) {
    for (const row of (c.keyboard || [])) {
      for (const b of row) {
        if (by[b.data] || b.data === SOUP.MODULE_NAME) continue
        if (ENTRY.claim(b.data) === true) { callBtns.push([c.name, b.data]); continue }
        dead.push(c.name + '→' + b.data)
      }
    }
  }
  ok('B7 所有键盘按钮零死链：要么指向下一层真实行 / 返回子菜单，要么能被插件真认领',
    dead.length === 0, dead)

  ok('B8 全部 16 个真调按钮都能被插件认领（L2 两页各 2 个 + L4 十二个场景）',
    callBtns.length === 16 && callBtns.every(([, d]) => ENTRY.claim(d) === true), callBtns.length)

  ok('B9 键盘全部 ≤5 行 / 每行 ≤3 列（QQ 官方上限内）',
    cs.every(c => !c.keyboard || (c.keyboard.length <= 5 && c.keyboard.every(r => r.length <= 3))))

  ok('B10 一级备用组件标识 / 显示名 / 图标 / 播种标记稳定，且刻意不叫裸「毒鸡汤」',
    SOUP.STANDBY_ID === 'menu_poison_soup' && SOUP.spec.name === '☠️ 毒鸡汤铺' &&
    SOUP.spec.icon === '☠️' && SOUP.SEEDED_TYPE === 'poison_soup_children_seeded' &&
    SOUP.spec.name !== '毒鸡汤' && SOUP.spec.commands.filter(SOUP.isTopLevel).length === 4)

  ok('B11 每一级页面都写明「不可按主题筛选 / 打卡标签」的诚实边界（零误导）',
    SOUP.HONEST_NOTE.indexOf('不支持按主题筛选') >= 0 &&
    SOUP.HELP_TEXT.indexOf('未公布 21 类的完整清单') >= 0 &&
    cs.every(c => c.reply.indexOf('不支持按主题筛选') >= 0 || c.name === '玩法说明'))
}

/* ═════════════ C. 插件 run 真跑 ═════════════ */
async function runC() {
  section('C. 插件 run 真跑（官方样例 / form 恒空 / 场景词只作标签 / 各级错误 / 0 结果不编造）')
  const c1 = ctxOf(okResponder(OFFICIAL))
  const r1 = await ENTRY.run({ query: '毒鸡汤' }, c1)
  ok('C1 官方返回样例 → emposion 逐字原样输出，零本地编造',
    r1.ok && r1.data.schema === 'poison-soup/v1' && r1.data.text === QUOTE &&
    r1.data.length === Array.from(QUOTE).length && r1.data.resId === OFFICIAL.showapi_res_id &&
    r1.data.replyText.indexOf(QUOTE) >= 0 && r1.data.disclaimer.length > 0 &&
    r1.data.overSuggestedLength === false, r1.ok ? { n: r1.data.length } : r1.error)

  ok('C2 请求逐字为「2784-1 + POST + showapiAppKey + form 恒空」，零文档外参数',
    c1.calls.length === 1 && c1.calls[0].path === '/2784-1' && c1.calls[0].method === 'POST' &&
    c1.calls[0].credential === 'showapiAppKey' &&
    c1.calls[0].form && typeof c1.calls[0].form === 'object' &&
    Object.keys(c1.calls[0].form).length === 0, c1.calls[0] && c1.calls[0].form)

  const c3 = ctxOf(okResponder(OFFICIAL))
  const r3 = await ENTRY.run({ query: '毒鸡汤 职场' }, c3)
  ok('C3 场景词「职场」只作展示标签，绝不进 form / 不假装按主题筛选，正文不暴露接口细节',
    r3.ok && r3.data.scene === '职场' && Object.keys(c3.calls[0].form).length === 0 &&
    // 2026-11-15 展示净化：场景标签保留，接口编号 / 参数口径 / 英文字段名一律不进正文。
    has(r3.data.replyText, '场景：职场') && !has(r3.data.replyText, '场景引导') &&
    !has(r3.data.replyText, '2784-1') && !has(r3.data.replyText, '零业务参数') &&
    !has(r3.data.replyText, 'showapi_res_body'))

  const c4 = ctxOf(okResponder(OFFICIAL))
  const r4 = await ENTRY.run({ query: '' }, c4)
  ok('C4 桌面端空输入直接执行 → 真调一次并回上游原文（零业务参数的正确行为）',
    r4.ok && r4.data.text === QUOTE && c4.calls.length === 1 && Object.keys(c4.calls[0].form).length === 0)

  const r5 = await ENTRY.run({ query: '毒鸡汤' }, ctxOf(okResponder(
    { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} })))
  ok('C5 系统级错误 -1004 → 逐字回 SHOWAPI_RES_CODE + appKey err，绝不包装成功',
    !r5.ok && r5.error.code === 'SHOWAPI_RES_CODE' && has(r5.error.message, '-1004') &&
    has(r5.error.message, 'appKey err') && r5.data.decline === false)

  const r6 = await ENTRY.run({ query: '毒鸡汤' }, ctxOf(okResponder(
    envelope({ ret_code: -1, remark: '服务繁忙', emposion: '' }))))
  ok('C6 业务级 ret_code=-1 → 逐字回上游 remark',
    !r6.ok && r6.error.code === 'PS_FAIL' && has(r6.error.message, '服务繁忙'))

  const emptyBodies = [
    envelope({ ret_code: 0, emposion: '' }),
    envelope({ ret_code: 0 }),
    envelope({ ret_code: 0, emposion: '   ' }),
    envelope({ ret_code: 0, emposion: 12345 })
  ]
  const empties = []
  for (const b of emptyBodies) empties.push(await ENTRY.run({ query: '毒鸡汤' }, ctxOf(okResponder(b))))
  ok('C7 emposion 空串 / 缺字段 / 全空白 / 非字符串四种 0 结果 → 全 PS_NO_TEXT，绝不编造兜底金句',
    empties.every(r => !r.ok && r.error.code === 'PS_NO_TEXT' && r.data.decline === false) &&
    empties.every(r => JSON.stringify(r).indexOf(QUOTE) < 0))

  const missCtx = ctxOf(() => ({ ok: false, error: { code: 'SHOWAPI_CREDENTIAL_MISSING', message: '尚未配置在线数据源凭据' } }))
  const r8 = await ENTRY.run({ query: '毒鸡汤' }, missCtx)
  ok('C8 缺凭据 → 错误码原样透传，绝不假装查到',
    !r8.ok && r8.error.code === 'SHOWAPI_CREDENTIAL_MISSING' && missCtx.calls.length === 1)

  const r9 = await ENTRY.run({ query: '毒鸡汤' }, { log: () => {} })
  ok('C9 主程序未给 requestJson → HTTP_NOT_AVAILABLE（插件不能自行联网）',
    !r9.ok && r9.error.code === 'HTTP_NOT_AVAILABLE')

  const r10 = await ENTRY.run({ query: '毒鸡汤' }, ctxOf(() => (
    { ok: false, error: { code: 'HTTP_TIMEOUT', message: '上游请求超时' } })))
  const r11 = await ENTRY.run({ query: '毒鸡汤' }, { log: () => {}, requestJson: async () => { throw new Error('socket hang up') } })
  ok('C10 网络层错误码 / 请求异常都原样透传',
    !r10.ok && r10.error.code === 'HTTP_TIMEOUT' && !r11.ok && r11.error.code === 'PS_REQUEST_ERROR' &&
    has(r11.error.message, 'socket hang up'))

  const c12 = ctxOf(okResponder(OFFICIAL))
  const r12 = await ENTRY.run({ query: '你好' }, c12)
  ok('C11 非意图文本（插件中心试运行）→ decline:true 静默放行，零外部请求',
    !r12.ok && r12.error.code === 'PS_NO_INTENT' && r12.data.decline === true && c12.calls.length === 0)

  const longQuote = '很长的一句毒鸡汤，'.repeat(30)
  const r13 = await ENTRY.run({ query: '毒鸡汤' }, ctxOf(okResponder(
    envelope({ ret_code: 0, remark: '', emposion: longQuote }))))
  ok('C12 上游超过官方建议 170 字 → 结构化如实记录、正文逐字保留原文且不带技术溯源行',
    r13.ok && r13.data.text === longQuote && r13.data.overSuggestedLength === true &&
    r13.data.length > 170 && !has(r13.data.replyText, 'showapi_res_body') &&
    !has(r13.data.replyText, '未作本地改写') && has(r13.data.replyText, longQuote))

  ok('C13 sources 真标本次调用与官方文档，且明确零业务参数',
    r1.data.sources.length === 2 && r1.data.sources[0].path === 'route.showapi.com/2784-1' &&
    has(r1.data.sources[0].note, OFFICIAL.showapi_res_id) &&
    r1.data.sources[1].path === 'www.showapi.com/openapi/market/2784.yaml')
}

/* ═════════════ D. 命令库 action 真跑 ═════════════ */
async function runD() {
  section('D. 命令库真跑（备用播种 / 三道门控 / 启用-收回-再启用 / QQ 主菜单）')
  {
    const store = makeStore()
    const H = loadCmds(SRC.cmds)
    const call = (a, p) => H[a]({ payload: p || {}, user: USER, coll: store.col })
    const lt = await call('command/list_module_templates')
    const tpl = (store.data['bot_module_templates'] || []).find(t => t.id === SOUP.STANDBY_ID)
    ok('D1 list_module_templates 在一级模板库播下 menu_poison_soup 备用卡（含 20 行分级命令）',
      lt.ok && !!tpl && tpl.sourceType === 'standby' && tpl.name === SOUP.spec.name &&
      (tpl.commands || []).length === 20 && (tpl.commands || []).some(c => c.parent === '职场生存') &&
      (tpl.commands || []).every(c => c.data === c.name))

    const again = await call('command/list_module_templates')
    ok('D2 二次读取不重复播种（幂等）',
      again.ok && (store.data['bot_module_templates'] || []).filter(t => t.id === SOUP.STANDBY_ID).length === 1)
  }
  {
    const store = makeStore()
    const a1 = await SOUP.ensureChildren(store.col, SCOPE)
    ok('D3 门控①：模块未激活 → 零写入', a1.added === 0 && a1.reason === 'module-not-active')

    store.col('bot_modules').insertOne({ ...SCOPE, id: SOUP.STANDBY_ID, name: SOUP.spec.name, enabled: true })
    const a2 = await SOUP.ensureChildren(store.col, SCOPE)
    ok('D4 门控②：激活 + 0 行 → 补齐 20 行二~四级命令 + 落一条标记',
      a2.added === 20 && (store.data['custom_commands'] || []).length === 20 &&
      (store.data['bot_config'] || []).filter(d => d.type === SOUP.SEEDED_TYPE).length === 1 &&
      (store.data['custom_commands'] || []).every(c => c.sourceType === 'poison-soup-child' && c.parent !== undefined))

    const a3 = await SOUP.ensureChildren(store.col, SCOPE)
    ok('D5 门控③：已有标记 → 二次运行零动作（幂等、不复活）',
      a3.added === 0 && a3.reason === 'already-seeded' && (store.data['custom_commands'] || []).length === 20)

    const store2 = makeStore()
    store2.col('bot_modules').insertOne({ ...SCOPE, id: SOUP.STANDBY_ID, enabled: true })
    store2.col('custom_commands').insertOne({ ...SCOPE, module: SOUP.STANDBY_ID, name: '我自己建的', banked: true, enabled: false })
    const a4 = await SOUP.ensureChildren(store2.col, SCOPE)
    ok('D6 已有任何原始行（含 banked / 停用）→ 只落标记，绝不覆盖用户数据',
      a4.added === 0 && a4.reason === 'already-present' && (store2.data['custom_commands'] || []).length === 1)
  }
  {
    const store = makeStore()
    const H = loadCmds(SRC.cmds)
    const call = (a, p) => H[a]({ payload: p || {}, user: USER, coll: store.col })
    await call('command/list_module_templates')
    const act = await call('command/template_activate', { id: SOUP.STANDBY_ID })
    const mod = (store.data['bot_modules'] || []).find(m => m.id === SOUP.STANDBY_ID)
    const oc = (store.data['bot_config'] || []).find(d => d.type === 'command_order_override') || {}
    ok('D7 启用备用组件 → bot_modules 激活 + 20 行进 custom_commands + 进 moduleOrder',
      act.ok && mod && mod.enabled === true &&
      (store.data['custom_commands'] || []).filter(c => c.module === SOUP.STANDBY_ID).length === 20 &&
      (oc.moduleOrder || []).indexOf(SOUP.STANDBY_ID) >= 0)

    const bank = await call('command/template_bank', { id: SOUP.STANDBY_ID })
    const tpl = (store.data['bot_module_templates'] || []).find(t => t.sourceId === SOUP.STANDBY_ID)
    ok('D8 收回为备用 → 模块/命令清除 + 模板重建且完整保留 data（状态可回退）',
      bank.ok && !(store.data['bot_modules'] || []).find(m => m.id === SOUP.STANDBY_ID) &&
      (store.data['custom_commands'] || []).filter(c => c.module === SOUP.STANDBY_ID).length === 0 &&
      !!tpl && (tpl.commands || []).length === 20 && (tpl.commands || []).every(c => c.data === c.name))

    const act2 = await call('command/template_activate', { id: tpl.id })
    ok('D9 再启用 → 20 行按钮触发串仍在，四级下钻不断裂',
      act2.ok && (store.data['custom_commands'] || []).filter(c => c.module === SOUP.STANDBY_ID).length === 20 &&
      (store.data['custom_commands'] || []).every(c => c.data === c.name))
  }
  {
    const kb = MENU.mainMenuKeyboardForOrder([SOUP.STANDBY_ID], [], [
      { id: SOUP.STANDBY_ID, name: SOUP.spec.name, icon: SOUP.spec.icon }
    ])
    const buttons = flatKb(kb)
    ok('D10 激活的用户模块进 QQ 主菜单（16 钮），且按钮 data 为模块名（点开子菜单）',
      buttons.length === 16 && !!buttons.find(b => has(b.label, '毒鸡汤铺') && b.data === SOUP.spec.name),
      buttons.map(b => b.label).join('|'))
  }
}

/* ═════════════ E. QQ 端到端 ═════════════ */
async function runE() {
  section('E. QQ 端到端（L1 → L2 → L3 → L4 → 真调按钮 → 插件认领）')
  const data = {
    bot_config: [{ ...SCOPE, type: 'command_order_override' }],
    bot_modules: [{ ...SCOPE, id: SOUP.STANDBY_ID, name: SOUP.spec.name, icon: SOUP.spec.icon, desc: SOUP.spec.desc, enabled: true }],
    custom_commands: SOUP.spec.commands.map((c, i) => ({
      ...SCOPE, id: 'cc_ps_' + i, module: SOUP.STANDBY_ID, name: c.name, label: c.label,
      data: c.data, reply: c.reply, keyboard: c.keyboard, parent: c.parent, enabled: true
    }))
  }
  const db = dbOf(data)
  const ctx = { botAppId: 'bot_ps', ownerUserId: 'u_ps' }

  const l2 = await RC.userModuleMenuForBot(db, ctx, SOUP.spec.name)
  const l2b = flatKb(l2 && l2.keyboard)
  ok('E1 点一级「☠️ 毒鸡汤铺」→ L2 子菜单只出 4 个顶层按钮（20 行不平铺）',
    !!(l2 && l2._source === 'user_module') && l2b.length === 4 &&
    l2b.map(b => b.data).join(',') === '今日暴击,场景打卡,每日一剂,玩法说明', l2b.map(b => b.label))

  const emptyData = {
    bot_config: [{ ...SCOPE, type: 'command_order_override' }],
    bot_modules: [{ ...SCOPE, id: SOUP.STANDBY_ID, name: SOUP.spec.name, enabled: true }],
    custom_commands: []
  }
  const l2Empty = await RC.userModuleMenuForBot(dbOf(emptyData), ctx, SOUP.spec.name)
  ok('E2 半生成态（0 行）只读兜底也只出 4 个顶层按钮，零写入零编造',
    !!l2Empty && flatKb(l2Empty.keyboard).length === 4 && emptyData.custom_commands.length === 0)

  const tL2 = await RC.lookupTemplate(db, '场景打卡', ctx)
  const bL2 = flatKb(tL2 && tL2.keyboard)
  ok('E3 点 L2「场景打卡」→ 命中同名行，出 L3 四组场景按钮',
    !!tL2 && tL2._source === 'custom_command' &&
    ['职场生存', '情感催婚', '钱包身材', '社交内卷'].every(n => bL2.some(b => b.data === n)) &&
    has(tL2.content, '不支持按主题筛选'))

  const tL3 = await RC.lookupTemplate(db, '职场生存', ctx)
  const bL3 = flatKb(tL3 && tL3.keyboard)
  ok('E4 点 L3「职场生存」→ 出 L4 三个场景词按钮（层级真实到第四级）',
    !!tL3 && ['职场生存·加班', '职场生存·摸鱼', '职场生存·工资']
      .every(n => bL3.some(b => b.data === n)))

  const tL4 = await RC.lookupTemplate(db, '职场生存·加班', ctx)
  const bL4 = flatKb(tL4 && tL4.keyboard)
  const callBtn = bL4.find(b => b.data === '毒鸡汤 加班')
  ok('E5 点 L4「加班」→ 出 enter:true 真调按钮，且页面明确「不保证聊到加班」',
    !!tL4 && !!callBtn && callBtn.enter === true && has(tL4.content, '不保证聊到「加班」') &&
    has(tL4.content, '不是请求参数'))

  const tNone = await RC.lookupTemplate(db, RC.normalize(callBtn.data), ctx)
  ok('E6 最终触发串不会被模板链误命中（落到插件认领链路）', !tNone)
  ok('E7 最终触发串被 poison-soup-showapi 真认领 → scene=加班，仍无请求参数',
    ENTRY.claim(callBtn.data) === true && ENTRY.parseQuery(callBtn.data).scene === '加班')

  const cE = ctxOf(okResponder(OFFICIAL))
  const rE = await ENTRY.run({ text: callBtn.data }, cE)
  ok('E8 端到端真跑：从 L4 按钮出发，form 恒空，回上游真实金句',
    rE.ok && rE.data.text === QUOTE && Object.keys(cE.calls[0].form).length === 0 &&
    cE.calls[0].path === '/2784-1' && has(rE.data.replyText, '场景：加班'))

  const tToday = await RC.lookupTemplate(db, '今日暴击', ctx)
  const tDaily = await RC.lookupTemplate(db, '每日一剂', ctx)
  const todayCalls = flatKb(tToday && tToday.keyboard).filter(b => ENTRY.claim(b.data))
  const dailyCalls = flatKb(tDaily && tDaily.keyboard).filter(b => ENTRY.claim(b.data))
  ok('E9 「今日暴击」「每日一剂」两个 L2 页的真调按钮同样闭环（共 4 个）',
    todayCalls.length === 2 && dailyCalls.length === 2 &&
    todayCalls.concat(dailyCalls).every(b => b.enter === true))

  const otherData = {
    bot_config: [{ ...SCOPE, type: 'command_order_override' }],
    bot_modules: [{ ...SCOPE, id: 'menu_constellation', name: '🔮 星座助手', enabled: true }],
    custom_commands: [
      { ...SCOPE, module: 'menu_constellation', name: '星座运势', label: '🔮 星座运势', data: '星座运势', enabled: true },
      { ...SCOPE, module: 'menu_constellation', name: '星座配对', label: '💞 星座配对', data: '星座配对', enabled: true }
    ]
  }
  const other = await RC.userModuleMenuForBot(dbOf(otherData), ctx, '🔮 星座助手')
  ok('E10 顶层过滤只对两个 20 行模块生效，星座助手等既有用户模块一字不变',
    !!other && flatKb(other.keyboard).length === 2)
}

/* ═════════════ F. 变异翻红 ═════════════ */
async function runF() {
  section('F. 变异翻红（逐字替换后真跑，必须真的破坏特性）')
  // M1 0 结果包装成成功（编造金句）
  {
    const v = compile(replaceOnce(SRC.index,
      "    if (!text) {\n      return declineErr('PS_NO_TEXT'",
      "    if (false) {\n      return declineErr('PS_NO_TEXT'", 'M1 0 结果不拦截'),
      path.join(ROOT, P.index), {})
    const r = await v.run({ query: '毒鸡汤' }, ctxOf(okResponder(envelope({ ret_code: 0, emposion: '' }))))
    ok('M1 去掉 0 结果门控 → 空 emposion 被包装成成功（不编造判据翻红）',
      r.ok === true && r.data.text === ''); mutations++
  }
  // M2 臆造官方不存在的 topic 参数
  {
    const v = compile(replaceOnce(SRC.index,
      'path: PATH, method: \'POST\', credential: CREDENTIAL, form: {}',
      "path: PATH, method: 'POST', credential: CREDENTIAL, form: { topic: p.scene }",
      'M2 臆造 topic 参数'), path.join(ROOT, P.index), {})
    const c = ctxOf(okResponder(OFFICIAL))
    await v.run({ query: '毒鸡汤 职场' }, c)
    ok('M2 往 form 塞官方没有的 topic → 零业务参数契约翻红',
      Object.keys(c.calls[0].form).length === 1 && c.calls[0].form.topic === '职场'); mutations++
  }
  // M3 本地编造兜底金句
  {
    const v = compile(replaceOnce(SRC.index,
      "const text = typeof body.emposion === 'string' ? body.emposion.trim() : ''",
      "const text = (typeof body.emposion === 'string' && body.emposion.trim()) || '今天也要加油哦（本地编造）'",
      'M3 本地兜底金句'), path.join(ROOT, P.index), {})
    const r = await v.run({ query: '毒鸡汤' }, ctxOf(okResponder(envelope({ ret_code: 0, emposion: '' }))))
    ok('M3 加内置兜底金句 → 上游 0 结果时凭空出现本地文案（翻红）',
      r.ok === true && has(r.data.text, '本地编造')); mutations++
  }
  // M4 isTopLevel 恒 true → QQ 子菜单平铺 20 个
  {
    const mutated = replaceOnce(SRC.module,
      "  return !String((cmd && cmd.parent) || '')", "  return true", 'M4 顶层过滤失效')
    const fake = compile(mutated, path.join(ROOT, P.module), {})
    const data = {
      bot_config: [{ ...SCOPE, type: 'command_order_override' }],
      bot_modules: [{ ...SCOPE, id: SOUP.STANDBY_ID, name: SOUP.spec.name, enabled: true }],
      custom_commands: SOUP.spec.commands.map((c, i) => ({
        ...SCOPE, id: 'cc_ps_' + i, module: SOUP.STANDBY_ID, name: c.name, label: c.label,
        data: c.data, reply: c.reply, keyboard: c.keyboard, parent: c.parent, enabled: true
      }))
    }
    const rcMut = compile(SRC.reply, path.join(ROOT, P.reply), { './data/poisonSoupModule': fake })
    const menu = await rcMut.userModuleMenuForBot(dbOf(data), { botAppId: 'bot_ps', ownerUserId: 'u_ps' }, SOUP.spec.name)
    ok('M4 顶层过滤失效 → L2 子菜单把 20 行全平铺（层级判据翻红）',
      !!menu && flatKb(menu.keyboard).length > 4, menu && flatKb(menu.keyboard).length); mutations++
  }
  // M5 去掉 command/list 的自愈 → 半生成态永远 0 个按钮
  {
    const mutated = replaceOnce(SRC.cmds,
      "    try { await poisonSoup.ensureChildren(coll, s) } catch (e) { /* 自愈失败不阻断目录读取 */ }",
      "    /* mutated: skip poisonSoup ensureChildren */", 'M5 去掉自愈')
    const store = makeStore()
    store.col('bot_modules').insertOne({ ...SCOPE, id: SOUP.STANDBY_ID, name: SOUP.spec.name, enabled: true })
    const H = loadCmds(mutated)
    const list = await H['command/list']({ payload: {}, user: USER, coll: store.col })
    const mod = (list.data.modules || []).find(m => m.id === SOUP.STANDBY_ID)
    ok('M5 去掉自愈 → 半生成态一级按钮仍是 0 个按钮（特性翻红）',
      !(store.data['custom_commands'] || []).length &&
      (!mod || !(mod.commands || []).length), mod && (mod.commands || []).length); mutations++
  }
  // M6 备用卡播种指向错误 id → 一级模板库没有毒鸡汤备用组件
  {
    const mutated = replaceOnce(SRC.cmds,
      'const pid = poisonSoup.STANDBY_ID', "const pid = 'menu___mutated___'", 'M6 播种 id 被改')
    const store = makeStore()
    const H = loadCmds(mutated)
    await H['command/list_module_templates']({ payload: {}, user: USER, coll: store.col })
    ok('M6 备用卡播种 id 被改 → 一级模板库里找不到 menu_poison_soup（翻红）',
      !(store.data['bot_module_templates'] || []).find(t => t.id === SOUP.STANDBY_ID)); mutations++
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
  console.error('[verify-poison-chicken-soup] 守卫异常:', e && e.stack)
  process.exitCode = 1
})
