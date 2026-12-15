#!/usr/bin/env node
'use strict'
// 守卫：藏头诗生成（ShowAPI 950-1）+ 一级备用组件 + 二~四级菜单树 + QQ 接入 + 共享 AppKey。
//
// 铁律：真跑 > 正则；async 必 await 后再汇总退出；变异锚点逐字唯一且必须真的翻红；
//       缺凭据 / 上游失败 / 0 结果一律 fail-closed，绝不编造诗句；绝不臆造官方不存在的参数。
//
// 分层：
//   A 源码契约：manifest / 官方四参数 / 共享 AppKey / 不臆造 / 五部件
//   B 纯函数真跑：parseQuery / claim / spec 菜单树层级与键盘指向
//   C 插件 run 真跑：官方返回样例、四参数入 form、各级错误码、0 结果不编造
//   D 命令库 action 真跑：备用播种 / ensureChildren 三道门控 / 启用-收回-再启用保留 data
//   E QQ 端到端：主菜单含一级钮 / L2 子菜单只 4 个 / L2→L3→L4 下钻 / 前缀→插件认领
//   F 变异翻红（4 组）
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-acrostic-poem.js
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')

const P = {
  manifest: 'server/plugins/acrostic-showapi/manifest.json',
  index: 'server/plugins/acrostic-showapi/index.js',
  readme: 'server/plugins/acrostic-showapi/README.md',
  notes: 'server/plugins/acrostic-showapi/data/notes.json',
  placeholder: 'server/plugins/acrostic-showapi/assets/placeholder.svg',
  recipeMf: 'server/plugins/recipe-showapi/manifest.json',
  newsMf: 'server/plugins/news-showapi/manifest.json',
  poetryMf: 'server/plugins/poetry-showapi/manifest.json',
  creds: 'server/src/pluginCredentials.js',
  cmds: 'server/src/actions/commands.js',
  reply: 'server/src/replyCatalog.js',
  module: 'server/src/data/acrosticModule.js',
  menu: 'server/src/data/menuCatalog.js'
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

// ── mock coll（与 verify-constellation-standby 同口径）──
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
// replyCatalog 用 db.collection(...).findOne / find().toArray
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

const SCOPE = { ownerUserId: 'u_ac', botAppId: 'bot_ac' }
const USER = { uid: 'u_ac', botAppId: 'bot_ac' }

const ENTRY = require(path.join(ROOT, P.index))
const ACROSTIC = require(path.join(ROOT, P.module))
const MENU = require(path.join(ROOT, P.menu))
const RC = require(path.join(ROOT, P.reply))
const MF = JSON.parse(SRC.manifest)
const RECIPE_MF = JSON.parse(SRC.recipeMf)
const NEWS_MF = JSON.parse(SRC.newsMf)
const POETRY_MF = JSON.parse(SRC.poetryMf)
const CREDS = require(path.join(ROOT, P.creds))

// 官方 950-1 文档返回示例（逐字取自 https://www.showapi.com/apis/acrostic-poem-poem-950-1）
const OFFICIAL = {
  showapi_res_code: 0, showapi_res_error: '', showapi_res_id: 'ce135f6739294c63be0c021b76b6fbff',
  showapi_res_body: {
    ret_code: 0,
    list: [
      '易识浮生理，源发在深空。接叶制茅亭，口眼不相营。',
      '易成还易衰，源出昆仑中。接武在文章，口传不死方。',
      '易此从远方，源水不离秦。接膝犹嫌远，口宣雨露言。'
    ]
  }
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
  section('A. 源码契约（官方四参数 / 共享 AppKey / 不臆造 / 五部件）')
  ok('A1 manifest 逐字核对 ShowAPI 950-1：单接入点 / 域名白名单 / 凭据名 / 超时 / 上限',
    MF.id === 'acrostic-showapi' && MF.apiVersion === 1 && MF.output.schema === 'acrostic/v1' &&
    MF.network && MF.network.enabled === true && MF.network.host === 'route.showapi.com' &&
    MF.network.allowHosts.length === 1 && MF.network.allowHosts[0] === 'route.showapi.com' &&
    MF.network.allowPaths.length === 1 && MF.network.allowPaths[0] === '/950-1' &&
    MF.network.credential === 'showapiAppKey' && MF.network.timeoutMs === 8000 &&
    MF.network.maxBytes === 262144 && MF.qq && MF.qq.enabled === true && MF.qq.claim === true)

  ok('A2 与菜谱 / 新闻 / 诗词共用同一 AppKey，且凭据层只有这一个字段（无第四张卡）',
    RECIPE_MF.network.credential === 'showapiAppKey' && NEWS_MF.network.credential === 'showapiAppKey' &&
    POETRY_MF.network.credential === 'showapiAppKey' &&
    CREDS.CREDENTIALS.length === 1 && CREDS.CREDENTIALS[0].key === 'showapiAppKey' &&
    CREDS.ALL_KEYS.length === 1 && has(SRC.creds, 'acrostic-showapi') && has(SRC.creds, '未新增任何凭据字段'))

  ok('A3 只调 950-1 四参数，form 逐字为 num/type/yayuntype/key（不追加文档外参数）',
    has(SRC.index, "form: { num: p.num, type: p.type, yayuntype: p.yayuntype, key: p.key }") &&
    has(SRC.index, "const PATH = '/950-1'") && has(SRC.index, "const CREDENTIAL = 'showapiAppKey'") &&
    !/baobian|褒贬参数|word:\s*p\.|positive|sentiment/i.test(SRC.index))

  ok('A4 官方参数枚举逐字落地：num 5/7、type 1~5、yayuntype 1~3、key 最多 8 字',
    has(SRC.index, "'5': '五言', '7': '七言'") &&
    has(SRC.index, "'1': '藏头', '2': '藏尾', '3': '藏中', '4': '递增', '5': '递减'") &&
    has(SRC.index, "'1': '双句一压', '2': '双句押韵', '3': '一三四押'") &&
    has(SRC.index, 'const MAX_KEY_CHARS = 8') && has(SRC.index, 'AC_KEY_TOO_LONG'))

  ok('A5 不编造：诗句只取上游 list，0 结果 / 各级错误码 / 缺凭据一律 fail-closed',
    has(SRC.index, 'Array.isArray(body.list)') && has(SRC.index, "AC_NO_POEM") &&
    has(SRC.index, 'SHOWAPI_RES_CODE') && has(SRC.index, 'HTTP_NOT_AVAILABLE') &&
    has(SRC.index, 'showapi_res_code') && has(SRC.index, 'body.ret_code') &&
    has(SRC.readme, '不内置任何诗句数据') && JSON.parse(SRC.notes).builtinPoems.length === 0)

  ok('A6 「选词 / 押韵 / 褒贬优先」如实标注：押韵有参数、选词=用户输入 key、褒贬无独立开关',
    has(SRC.readme, '褒贬优先') && has(SRC.readme, '独立开关') && has(SRC.readme, '不伪造参数') &&
    has(SRC.manifest, '绝不臆造参数') && has(SRC.index, '内置倾向') &&
    has(SRC.module, '褒贬倾向属上游生成模型的内置表现'))

  ok('A7 五部件齐备 + 运行时扫描为 ready',
    fs.existsSync(path.join(ROOT, P.readme)) && fs.existsSync(path.join(ROOT, P.notes)) &&
    fs.existsSync(path.join(ROOT, P.placeholder)) &&
    require(path.join(ROOT, 'server/src/pluginRuntime')).inspectPlugin(null, 'acrostic-showapi').state === 'ready')
}

/* ═════════════ B. 纯函数真跑 ═════════════ */
function runB() {
  section('B. parseQuery / claim / 二~四级菜单树真跑')
  const cases = [
    ['藏头 易源数据', { num: '5', type: '1', yayuntype: '1', key: '易源数据' }],
    ['藏尾 七言 生日快乐', { num: '7', type: '2', yayuntype: '1', key: '生日快乐' }],
    ['藏中 五言 押韵2 一帆风顺', { num: '5', type: '3', yayuntype: '2', key: '一帆风顺' }],
    ['递增 五言 心想事成', { num: '5', type: '4', yayuntype: '1', key: '心想事成' }],
    ['递减 七言 一三四押 万事如意', { num: '7', type: '5', yayuntype: '3', key: '万事如意' }],
    ['作诗 藏尾 七言 双句押韵 百年好合', { num: '7', type: '2', yayuntype: '2', key: '百年好合' }]
  ]
  ok('B1 6 组自然语言指令 → 官方四参数逐字正确（含默认五言 / 藏头 / 双句一压）',
    cases.every(([t, exp]) => {
      const p = ENTRY.parseQuery(t)
      return !p.error && p.num === exp.num && p.type === exp.type && p.yayuntype === exp.yayuntype && p.key === exp.key
    }), cases.map(([t]) => [t, ENTRY.parseQuery(t)]))

  const claims = cases.map(c => c[0])
  const noise = ['你好', '藏头诗', '藏头', '春望', '菜谱 红烧肉', '星座运势', '查诗 春望',
    '藏头 一二三四五六七八九', '', '帮我写首诗', '白羊座 本周']
  ok('B2 claim 只认显式前缀 + 合法关键字；裸「藏头诗」让位给一级子菜单、闲聊零劫持',
    claims.every(t => ENTRY.claim(t) === true) && noise.every(t => ENTRY.claim(t) === false),
    { claims: claims.map(t => [t, ENTRY.claim(t)]), noise: noise.map(t => [t, ENTRY.claim(t)]) })

  ok('B3 关键字超 8 字 / 空关键字 一律拒绝，不静默截断',
    ENTRY.parseQuery('藏头 一二三四五六七八九').error === 'AC_KEY_TOO_LONG' &&
    ENTRY.parseQuery('藏头').error === 'AC_KEY_EMPTY' &&
    ENTRY.parseQuery('藏头 五言 押韵2').error === 'AC_KEY_EMPTY')

  const cs = ACROSTIC.spec.commands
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
  ok('B4 菜单树真有二级 / 三级 / 四级三层（4 / 4 / 12 行，共 20 行）',
    cs.length === 20 && dist[2] === 4 && dist[3] === 4 && dist[4] === 12, dist)

  ok('B5 行 name 全局唯一、data === name（点击触发串可直接命中同名 custom_command）',
    new Set(cs.map(c => c.name)).size === cs.length && cs.every(c => c.data === c.name))

  const missing = []
  for (const c of cs) {
    for (const row of (c.keyboard || [])) {
      for (const b of row) {
        if (b.enter === false) continue
        if (by[b.data] || b.data === ACROSTIC.MODULE_NAME || b.data === '帮助') continue
        missing.push(c.name + '→' + b.data)
      }
    }
  }
  ok('B6 所有下钻按钮 data 都指向真实存在的下一层行（零死链）', missing.length === 0, missing)

  ok('B7 键盘全部 ≤5 行 / 每行 ≤3 列（QQ 官方上限内）',
    cs.every(c => !c.keyboard || (c.keyboard.length <= 5 && c.keyboard.every(r => r.length <= 3))))

  const prefixes = []
  for (const c of cs) {
    for (const row of (c.keyboard || [])) {
      for (const b of row) if (b.enter === false) prefixes.push([c.name, b.data])
    }
  }
  ok('B8 所有 enter:false 前缀补上关键字后都能被插件真认领（选词链路闭环）',
    prefixes.length >= 14 && prefixes.every(([, p]) => ENTRY.claim(p + '易源数据') === true),
    prefixes.slice(0, 3))

  ok('B9 一级备用组件标识 / 显示名 / 描述稳定（不带裸「藏头诗」，避免首词匹配撞车）',
    ACROSTIC.STANDBY_ID === 'menu_acrostic' && ACROSTIC.spec.name === '✍️ 藏头诗创作' &&
    ACROSTIC.spec.icon === '✍️' && ACROSTIC.SEEDED_TYPE === 'acrostic_children_seeded' &&
    ACROSTIC.spec.commands.filter(ACROSTIC.isTopLevel).length === 4)
}

/* ═════════════ C. 插件 run 真跑 ═════════════ */
async function runC() {
  section('C. 插件 run 真跑（官方样例 / 四参数入 form / 各级错误 / 0 结果不编造）')
  const c1 = ctxOf(okResponder(OFFICIAL))
  const r1 = await ENTRY.run({ query: '藏头 易源数据' }, c1)
  ok('C1 官方返回样例 → 3 首诗句逐字原样输出，零本地编造',
    r1.ok && r1.data.schema === 'acrostic/v1' && r1.data.poems.length === 3 &&
    r1.data.poems[0] === OFFICIAL.showapi_res_body.list[0] &&
    r1.data.poems[2] === OFFICIAL.showapi_res_body.list[2] &&
    r1.data.replyText.indexOf(OFFICIAL.showapi_res_body.list[1]) >= 0 &&
    r1.data.count === 3 && r1.data.key === '易源数据' && r1.data.disclaimer.length > 0,
    r1.ok ? { n: r1.data.count } : r1.error)

  ok('C2 请求 form 逐字为官方四参数、路径 /950-1、凭据名 showapiAppKey，无第五参数',
    c1.calls.length === 1 && c1.calls[0].path === '/950-1' && c1.calls[0].method === 'POST' &&
    c1.calls[0].credential === 'showapiAppKey' &&
    Object.keys(c1.calls[0].form).sort().join(',') === 'key,num,type,yayuntype' &&
    c1.calls[0].form.num === '5' && c1.calls[0].form.type === '1' &&
    c1.calls[0].form.yayuntype === '1' && c1.calls[0].form.key === '易源数据')

  const c2 = ctxOf(okResponder(OFFICIAL))
  const r2 = await ENTRY.run({ query: '藏尾 七言 押韵3 生日快乐' }, c2)
  ok('C3 藏尾 / 七言 / 一三四押真映射到 type=2 / num=7 / yayuntype=3',
    r2.ok && c2.calls[0].form.type === '2' && c2.calls[0].form.num === '7' &&
    c2.calls[0].form.yayuntype === '3' && c2.calls[0].form.key === '生日快乐' &&
    r2.data.summary.indexOf('七言藏尾') >= 0 && r2.data.summary.indexOf('一三四押') >= 0)

  const r3 = await ENTRY.run({ query: '藏头 易源数据' }, ctxOf(okResponder(
    { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} })))
  ok('C4 系统级错误 -1004 → 逐字回 SHOWAPI_RES_CODE + appKey err，绝不包装成功',
    !r3.ok && r3.error.code === 'SHOWAPI_RES_CODE' && has(r3.error.message, '-1004') &&
    has(r3.error.message, 'appKey err') && r3.data.decline === false)

  const r4 = await ENTRY.run({ query: '藏头 易源数据' }, ctxOf(okResponder(
    envelope({ ret_code: -1, remark: '关键字不合法', list: [] }))))
  ok('C5 业务级 ret_code 非 0 → 逐字回上游原因',
    !r4.ok && r4.error.code === 'AC_FAIL' && has(r4.error.message, '关键字不合法'))

  const r5 = await ENTRY.run({ query: '藏头 易源数据' }, ctxOf(okResponder(
    envelope({ ret_code: 0, list: [] }))))
  ok('C6 上游 list 为空 → AC_NO_POEM，绝不编造诗句、绝不用演示数据兜底',
    !r5.ok && r5.error.code === 'AC_NO_POEM' && r5.data.decline === false &&
    !r5.data.replyText && JSON.stringify(r5).indexOf('易识浮生理') < 0)

  const r6 = await ENTRY.run({ query: '藏头 易源数据' }, ctxOf(okResponder(
    envelope({ ret_code: 0, list: ['', '   ', null] }))))
  ok('C7 list 全是空串 / null → 同样视为 0 结果',
    !r6.ok && r6.error.code === 'AC_NO_POEM')

  const missCtx = ctxOf(() => ({ ok: false, error: { code: 'SHOWAPI_CREDENTIAL_MISSING', message: '尚未配置在线数据源凭据' } }))
  const r7 = await ENTRY.run({ query: '藏头 易源数据' }, missCtx)
  ok('C8 缺凭据 → 错误码原样透传，绝不假装查到',
    !r7.ok && r7.error.code === 'SHOWAPI_CREDENTIAL_MISSING' && missCtx.calls.length === 1)

  const r8 = await ENTRY.run({ query: '藏头 易源数据' }, { log: () => {} })
  ok('C9 主程序未给 requestJson → HTTP_NOT_AVAILABLE（插件不能自行联网）',
    !r8.ok && r8.error.code === 'HTTP_NOT_AVAILABLE')

  const r9 = await ENTRY.run({ query: '藏头 易源数据' }, ctxOf(() => (
    { ok: false, error: { code: 'HTTP_TIMEOUT', message: '上游请求超时' } })))
  ok('C10 网络层错误码原样透传', !r9.ok && r9.error.code === 'HTTP_TIMEOUT')

  const r10 = await ENTRY.run({ query: '你好' }, ctxOf(okResponder(OFFICIAL)))
  ok('C11 非意图文本（插件中心试运行）→ decline:true 静默放行，零外部请求',
    !r10.ok && r10.error.code === 'AC_NO_INTENT' && r10.data.decline === true)

  ok('C12 官方 OpenAPI 的 5 种 type / 2 种 num / 3 种 yayuntype 全覆盖且值域合法',
    Object.keys(ENTRY.TYPE_LABEL).length === 5 && Object.keys(ENTRY.NUM_LABEL).length === 2 &&
    Object.keys(ENTRY.RHYME_LABEL).length === 3 &&
    ['藏头', '藏尾', '藏中', '递增', '递减'].every((w, i) => ENTRY.parseQuery(w + ' 五言 一帆风顺').type === String(i + 1)))
}

/* ═════════════ D. 命令库 action 真跑 ═════════════ */
async function runD() {
  section('D. 命令库真跑（备用播种 / 三道门控 / 启用-收回-再启用 / QQ 主菜单）')
  // D1 幂等播种
  {
    const store = makeStore()
    const H = loadCmds(SRC.cmds)
    const call = (a, p) => H[a]({ payload: p || {}, user: USER, coll: store.col })
    const lt = await call('command/list_module_templates')
    const tpl = (store.data['bot_module_templates'] || []).find(t => t.id === ACROSTIC.STANDBY_ID)
    ok('D1 list_module_templates 在一级模板库播下 menu_acrostic 备用卡（含 20 行分级命令）',
      lt.ok && !!tpl && tpl.sourceType === 'standby' && tpl.name === ACROSTIC.spec.name &&
      (tpl.commands || []).length === 20 && (tpl.commands || []).some(c => c.parent === '五言藏头') &&
      (tpl.commands || []).every(c => c.data === c.name))
    const again = await call('command/list_module_templates')
    ok('D2 二次读取不重复播种（幂等）',
      again.ok && (store.data['bot_module_templates'] || []).filter(t => t.id === ACROSTIC.STANDBY_ID).length === 1)
  }
  // D3 三道门控
  {
    const store = makeStore()
    const a1 = await ACROSTIC.ensureChildren(store.col, SCOPE)
    ok('D3 门控①：模块未激活 → 零写入', a1.added === 0 && a1.reason === 'module-not-active')

    store.col('bot_modules').insertOne({ ...SCOPE, id: ACROSTIC.STANDBY_ID, name: ACROSTIC.spec.name, enabled: true })
    const a2 = await ACROSTIC.ensureChildren(store.col, SCOPE)
    ok('D4 门控②：激活 + 0 行 → 补齐 20 行二~四级命令 + 落一条标记',
      a2.added === 20 && (store.data['custom_commands'] || []).length === 20 &&
      (store.data['bot_config'] || []).filter(d => d.type === ACROSTIC.SEEDED_TYPE).length === 1 &&
      (store.data['custom_commands'] || []).every(c => c.sourceType === 'acrostic-child' && c.parent !== undefined))

    const a3 = await ACROSTIC.ensureChildren(store.col, SCOPE)
    ok('D5 门控③：已有标记 → 二次运行零动作（幂等、不复活）',
      a3.added === 0 && a3.reason === 'already-seeded' && (store.data['custom_commands'] || []).length === 20)

    const store2 = makeStore()
    store2.col('bot_modules').insertOne({ ...SCOPE, id: ACROSTIC.STANDBY_ID, enabled: true })
    store2.col('custom_commands').insertOne({ ...SCOPE, module: ACROSTIC.STANDBY_ID, name: '我自己建的', banked: true, enabled: false })
    const a4 = await ACROSTIC.ensureChildren(store2.col, SCOPE)
    ok('D6 已有任何原始行（含 banked / 停用）→ 只落标记，绝不覆盖用户数据',
      a4.added === 0 && a4.reason === 'already-present' && (store2.data['custom_commands'] || []).length === 1)
  }
  // D7 启用 → 收回 → 再启用（含 data 保留回归）
  {
    const store = makeStore()
    const H = loadCmds(SRC.cmds)
    const call = (a, p) => H[a]({ payload: p || {}, user: USER, coll: store.col })
    await call('command/list_module_templates')
    const act = await call('command/template_activate', { id: ACROSTIC.STANDBY_ID })
    const mod = (store.data['bot_modules'] || []).find(m => m.id === ACROSTIC.STANDBY_ID)
    const oc = (store.data['bot_config'] || []).find(d => d.type === 'command_order_override') || {}
    ok('D7 启用备用组件 → bot_modules 激活 + 20 行进 custom_commands + 进 moduleOrder',
      act.ok && mod && mod.enabled === true &&
      (store.data['custom_commands'] || []).filter(c => c.module === ACROSTIC.STANDBY_ID).length === 20 &&
      (oc.moduleOrder || []).indexOf(ACROSTIC.STANDBY_ID) >= 0)

    const bank = await call('command/template_bank', { id: ACROSTIC.STANDBY_ID })
    const tpl = (store.data['bot_module_templates'] || []).find(t => t.sourceId === ACROSTIC.STANDBY_ID)
    ok('D8 收回为备用 → 模块/命令清除 + 模板重建且**完整保留 data**（本轮修复的回退 bug）',
      bank.ok && !(store.data['bot_modules'] || []).find(m => m.id === ACROSTIC.STANDBY_ID) &&
      (store.data['custom_commands'] || []).filter(c => c.module === ACROSTIC.STANDBY_ID).length === 0 &&
      !!tpl && (tpl.commands || []).length === 20 && (tpl.commands || []).every(c => c.data === c.name))

    const act2 = await call('command/template_activate', { id: tpl.id })
    ok('D9 再启用（状态回退可恢复）→ 20 行按钮触发串仍在，分级下钻不断裂',
      act2.ok && (store.data['custom_commands'] || []).filter(c => c.module === ACROSTIC.STANDBY_ID).length === 20 &&
      (store.data['custom_commands'] || []).every(c => c.data === c.name))
  }
  // D10 QQ 主菜单
  {
    const kb = MENU.mainMenuKeyboardForOrder(['menu_acrostic'], [], [
      { id: ACROSTIC.STANDBY_ID, name: ACROSTIC.spec.name, icon: ACROSTIC.spec.icon }
    ])
    const labels = flatKb(kb).map(b => b.label).join('|')
    ok('D10 激活的用户模块进 QQ 主菜单，且按钮 data 为模块名（点开子菜单）',
      has(labels, '藏头诗创作') && flatKb(kb).length === 16 &&
      !!flatKb(kb).find(b => has(b.label, '藏头诗创作') && b.data === ACROSTIC.spec.name), labels)
  }
}

/* ═════════════ E. QQ 端到端 ═════════════ */
async function runE() {
  section('E. QQ 端到端（L1 → L2 → L3 → L4 → 插件真认领）')
  const data = {
    bot_config: [{ ...SCOPE, botAppId: 'bot_ac', type: 'command_order_override', ownerUserId: 'u_ac' }],
    bot_modules: [{ ...SCOPE, id: ACROSTIC.STANDBY_ID, name: ACROSTIC.spec.name, icon: '✍️', desc: ACROSTIC.spec.desc, enabled: true }],
    custom_commands: ACROSTIC.spec.commands.map((c, i) => ({
      ...SCOPE, id: 'cc_ac_' + i, module: ACROSTIC.STANDBY_ID, name: c.name, label: c.label,
      data: c.data, reply: c.reply, keyboard: c.keyboard, parent: c.parent, enabled: true
    }))
  }
  const db = dbOf(data)
  const ctx = { botAppId: 'bot_ac', ownerUserId: 'u_ac' }

  const l2 = await RC.userModuleMenuForBot(db, ctx, ACROSTIC.spec.name)
  const l2b = flatKb(l2 && l2.keyboard)
  ok('E1 点一级「✍️ 藏头诗创作」→ L2 子菜单只出 4 个顶层按钮（20 行不平铺）',
    !!(l2 && l2._source === 'user_module') && l2b.length === 4 &&
    l2b.map(b => b.data).join(',') === '藏头作诗,藏尾作诗,情书祝福,作诗说明', l2b.map(b => b.label))

  const emptyData = {
    bot_config: [{ botAppId: 'bot_ac', ownerUserId: 'u_ac', type: 'command_order_override' }],
    bot_modules: [{ ...SCOPE, id: ACROSTIC.STANDBY_ID, name: ACROSTIC.spec.name, enabled: true }],
    custom_commands: []
  }
  const l2Empty = await RC.userModuleMenuForBot(dbOf(emptyData), ctx, ACROSTIC.spec.name)
  ok('E2 半生成态（0 行）只读兜底也只出 4 个顶层按钮，零写入零编造',
    !!l2Empty && flatKb(l2Empty.keyboard).length === 4 && emptyData.custom_commands.length === 0)

  // 逐层下钻：L2 → L3 → L4 → enter:false 前缀
  const tL2 = await RC.lookupTemplate(db, '藏头作诗', ctx)
  const bL2 = flatKb(tL2 && tL2.keyboard)
  ok('E3 点 L2「藏头作诗」→ 命中同名 custom_command，出 L3 诗体选择键盘',
    !!tL2 && tL2._source === 'custom_command' && bL2.some(b => b.data === '五言藏头') &&
    bL2.some(b => b.data === '七言藏头') && has(tL2.content, '请选择字数'))

  const tL3 = await RC.lookupTemplate(db, '五言藏头', ctx)
  const bL3 = flatKb(tL3 && tL3.keyboard)
  ok('E4 点 L3「五言藏头」→ 出 L4 三种押韵按钮（yayuntype 三档全覆盖）',
    !!tL3 && ['五言藏头·双句一压', '五言藏头·双句押韵', '五言藏头·一三四押']
      .every(n => bL3.some(b => b.data === n)))

  const tL4 = await RC.lookupTemplate(db, '五言藏头·双句押韵', ctx)
  const bL4 = flatKb(tL4 && tL4.keyboard)
  const prefixBtn = bL4.find(b => b.enter === false)
  ok('E5 点 L4「双句押韵」→ 出 enter:false 输入前缀按钮（只填前缀，关键字由用户补）',
    !!tL4 && !!prefixBtn && prefixBtn.data === '藏头 五言 押韵2 ' && has(tL4.content, '填入前缀'), bL4)

  const finalText = prefixBtn.data + '易源数据'
  const tNone = await RC.lookupTemplate(db, RC.normalize(finalText), ctx)
  ok('E6 最终触发串不会被模板链误命中（落到插件认领链路）', !tNone)
  ok('E7 最终触发串被 acrostic-showapi 真认领 → 解析出 type=1/num=5/yayuntype=2/key',
    ENTRY.claim(finalText) === true && (() => {
      const p = ENTRY.parseQuery(finalText)
      return p.num === '5' && p.type === '1' && p.yayuntype === '2' && p.key === '易源数据'
    })())

  // 端到端：真调（桩 requestJson）拿到官方诗句
  const cE = ctxOf(okResponder(OFFICIAL))
  const rE = await ENTRY.run({ text: finalText }, cE)
  ok('E8 端到端真跑：从 L4 前缀出发，四参数入 form，回上游真实诗句',
    rE.ok && rE.data.poems.length === 3 && cE.calls[0].form.yayuntype === '2' &&
    cE.calls[0].form.key === '易源数据' && rE.data.replyText.indexOf('易识浮生理') >= 0)

  // 其它用户模块不受 topOnly 影响
  const otherData = {
    bot_config: [{ botAppId: 'bot_ac', ownerUserId: 'u_ac', type: 'command_order_override' }],
    bot_modules: [{ ...SCOPE, id: 'menu_constellation', name: '🔮 星座助手', enabled: true }],
    custom_commands: [
      { ...SCOPE, module: 'menu_constellation', name: '星座运势', label: '🔮 星座运势', data: '星座运势', enabled: true },
      { ...SCOPE, module: 'menu_constellation', name: '星座配对', label: '💞 星座配对', data: '星座配对', enabled: true }
    ]
  }
  const other = await RC.userModuleMenuForBot(dbOf(otherData), ctx, '🔮 星座助手')
  ok('E9 顶层过滤只对 menu_acrostic 生效，星座助手等既有用户模块一字不变',
    !!other && flatKb(other.keyboard).length === 2)

  // 场景页 enter:false 前缀同样闭环
  const tScene = await RC.lookupTemplate(db, '情书祝福', ctx)
  const scenes = flatKb(tScene && tScene.keyboard).filter(b => b.enter === false)
  ok('E10 情书 / 生日 / 新婚 / 升学四个场景前缀都能被插件认领（选词引导闭环）',
    scenes.length === 4 && scenes.every(b => ENTRY.claim(b.data + '易源数据') === true), scenes.map(b => b.data))
}

/* ═════════════ F. 变异翻红 ═════════════ */
async function runF() {
  section('F. 变异翻红（逐字替换后真跑，必须真的破坏特性）')
  // M1 0 结果包装成成功（编造诗句）
  {
    const v = compile(replaceOnce(SRC.index,
      "    if (!list.length) {\n      return declineErr('AC_NO_POEM'",
      "    if (false) {\n      return declineErr('AC_NO_POEM'", 'M1 0 结果不拦截'),
      path.join(ROOT, P.index), {})
    const r = await v.run({ query: '藏头 易源数据' }, ctxOf(okResponder(envelope({ ret_code: 0, list: [] }))))
    ok('M1 去掉 0 结果门控 → 空 list 被包装成成功（不编造判据翻红）',
      r.ok === true && r.data.count === 0); mutations++
  }
  // M2 臆造官方不存在的「褒贬优先」参数
  {
    const v = compile(replaceOnce(SRC.index,
      "form: { num: p.num, type: p.type, yayuntype: p.yayuntype, key: p.key }",
      "form: { num: p.num, type: p.type, yayuntype: p.yayuntype, key: p.key, baobian: '1' }",
      'M2 臆造参数'), path.join(ROOT, P.index), {})
    const c = ctxOf(okResponder(OFFICIAL))
    await v.run({ query: '藏头 易源数据' }, c)
    ok('M2 往 form 塞官方没有的参数 → 四参数契约翻红',
      Object.keys(c.calls[0].form).length === 5 && c.calls[0].form.baobian === '1'); mutations++
  }
  // M3 isTopLevel 恒 true → QQ 子菜单平铺 20 个
  {
    const mutated = replaceOnce(SRC.module,
      "  return !String((cmd && cmd.parent) || '')", "  return true", 'M3 顶层过滤失效')
    const fake = compile(mutated, path.join(ROOT, P.module), {})
    const data = {
      bot_config: [{ botAppId: 'bot_ac', ownerUserId: 'u_ac', type: 'command_order_override' }],
      bot_modules: [{ ...SCOPE, id: ACROSTIC.STANDBY_ID, name: ACROSTIC.spec.name, enabled: true }],
      custom_commands: ACROSTIC.spec.commands.map((c, i) => ({
        ...SCOPE, id: 'cc_ac_' + i, module: ACROSTIC.STANDBY_ID, name: c.name, label: c.label,
        data: c.data, reply: c.reply, keyboard: c.keyboard, parent: c.parent, enabled: true
      }))
    }
    const rcMut = compile(SRC.reply, path.join(ROOT, P.reply), { './data/acrosticModule': fake })
    const menu = await rcMut.userModuleMenuForBot(dbOf(data), { botAppId: 'bot_ac', ownerUserId: 'u_ac' }, ACROSTIC.spec.name)
    ok('M3 顶层过滤失效 → L2 子菜单把 20 行全平铺（层级判据翻红）',
      !!menu && flatKb(menu.keyboard).length > 4, menu && flatKb(menu.keyboard).length); mutations++
  }
  // M4 去掉 command/list 的 acrostic 自愈 → 半生成态永远 0 个按钮
  {
    const mutated = replaceOnce(SRC.cmds,
      "    try { await acrostic.ensureChildren(coll, s) } catch (e) { /* 自愈失败不阻断目录读取 */ }",
      "    /* mutated: skip acrostic ensureChildren */", 'M4 去掉自愈')
    const store = makeStore()
    store.col('bot_modules').insertOne({ ...SCOPE, id: ACROSTIC.STANDBY_ID, name: ACROSTIC.spec.name, enabled: true })
    const H = loadCmds(mutated)
    const list = await H['command/list']({ payload: {}, user: USER, coll: store.col })
    const mod = (list.data.modules || []).find(m => m.id === ACROSTIC.STANDBY_ID)
    ok('M4 去掉自愈 → 半生成态一级按钮仍是 0 个按钮（特性翻红）',
      !(store.data['custom_commands'] || []).length &&
      (!mod || !(mod.commands || []).length), mod && (mod.commands || []).length); mutations++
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
  console.error('[verify-acrostic-poem] 守卫异常:', e && e.stack)
  process.exitCode = 1
})
