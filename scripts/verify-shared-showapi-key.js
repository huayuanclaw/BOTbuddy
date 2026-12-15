/**
 * 守卫：插件中心 15 个 ShowAPI 在线插件「共用同一把 AppKey」不变量。
 *
 * 背景（2026-11-15）：主人在插件中心看到 15 个插件，而两处配置卡还写着
 * 「填一次即可七用 / 十一用」，怀疑后加的 8 个插件是不是要另填一把 Key。
 * 本守卫逐字锁死整条凭据链，防止以后新增插件时偷偷引入第二个凭据字段：
 *
 *   manifest.network.credential == 'showapiAppKey'
 *     → index.js const CREDENTIAL == 'showapiAppKey' + requestJson 只传 CREDENTIAL
 *     → pluginRuntime.makeRequestJson 校验 spec.credential === net.credential
 *     → credentialFor(net.credential) 由 pluginMessage / actions 注入
 *     → pluginCredentials.valueFor 只认 plugin_credentials 里的这一个字段
 *     → 两处 UI（插件中心 / AI 助手）读写同一组 plugin/runtime/credential/* action
 *
 * 铁律：① 不连公网、不读明文 Key、不写库；② 提取数先断言 > 0；
 *       ③ 变异必翻红；④ 只认「一个字段」，任何第二凭据都判失败。
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const PLUGINS_DIR = path.join(ROOT, 'server', 'plugins')
const CREDS = path.join(ROOT, 'server/src/pluginCredentials')

const F = {
  creds: 'server/src/pluginCredentials.js',
  runtime: 'server/src/pluginRuntime.js',
  bridge: 'server/src/pluginMessage.js',
  actions: 'server/src/actions/pluginRuntime.js',
  serviceKeys: 'server/src/serviceKeys.js',
  uiPlugins: 'desktop/src/pages/plugins/Plugins.page.tsx',
  uiAi: 'desktop/src/pages/ai/Ai.page.tsx'
}

// 插件中心当前 15 个内置在线插件（目录名逐字清单）。新增 / 卸载插件必须同步这里。
const EXPECTED = [
  'acrostic-showapi',
  'disease-showapi',
  'dream-showapi',
  'health-showapi',
  'horoscope-pairing-showapi',
  'horoscope-showapi',
  'hotsearch-showapi',
  'hotwords-showapi',
  'lunar-showapi',
  'news-showapi',
  'number-fortune-showapi',
  'poetry-showapi',
  'poison-soup-showapi',
  'recipe-showapi',
  'zodiac-horoscope-showapi'
].sort()

const KEY = 'showapiAppKey'

let pass = 0, fail = 0, mutations = 0
const failures = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else {
    fail++; failures.push(name)
    console.log('  ❌ ' + name + (extra === undefined ? '' : '  ' + JSON.stringify(extra)))
  }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8') }

/* ── 可复跑的文本审计器：变异测试直接改文本副本再真跑它，不靠正则眼判 ── */
function audit(files) {
  const bad = []
  const dirs = files.__pluginIds || []
  if (dirs.length !== 15) bad.push('插件数不是 15')
  if (dirs.join('|') !== EXPECTED.join('|')) bad.push('插件目录清单与 15 项清单不一致')

  // ① 每个插件 manifest 的网络声明
  for (const id of dirs) {
    const raw = files['manifest:' + id]
    if (!raw) { bad.push('缺 manifest: ' + id); continue }
    let mf = null
    try { mf = JSON.parse(raw) } catch (e) { bad.push('manifest JSON 坏: ' + id); continue }
    const n = mf.network
    if (!n || n.enabled !== true) bad.push('network 未启用: ' + id)
    else {
      if (String(n.credential || '') !== KEY) bad.push('manifest 凭据名不是 ' + KEY + ': ' + id)
      if (String(n.host || '') !== 'route.showapi.com') bad.push('host 不是官方域: ' + id)
      if (!Array.isArray(n.allowHosts) || n.allowHosts.indexOf(n.host) < 0) bad.push('域名白名单不含 host: ' + id)
      if (!Array.isArray(n.allowPaths) || !n.allowPaths.length) bad.push('路径白名单为空: ' + id)
    }
    // ② 每个插件入口只用一个 CREDENTIAL 常量，且没有第二把 Key 的痕迹
    const src = files['index:' + id] || ''
    const creds = (src.match(/const\s+CREDENTIAL\s*=\s*'([^']+)'/g) || [])
    if (creds.length !== 1 || creds[0].indexOf("'" + KEY + "'") < 0) bad.push('CREDENTIAL 常量异常: ' + id)
    if (/credential\s*:\s*'/.test(src)) bad.push('requestJson 里出现凭据字符串字面量: ' + id)
    if (!/credential\s*:\s*CREDENTIAL/.test(src)) bad.push('requestJson 没用 CREDENTIAL: ' + id)
    if (/appKey\s*:\s*['"`]/.test(src)) bad.push('插件里疑似硬编码 appKey: ' + id)
    if (/process\.env\.[A-Z0-9_]*(APPKEY|APP_KEY)/i.test(src)) bad.push('插件私读环境变量凭据: ' + id)
  }

  // ③ 凭据真源：严格 1 个字段
  const cr = files[F.creds] || ''
  const decls = cr.match(/^\s*\{\s*$/gm) || []
  const keyMatches = cr.match(/key:\s*'([^']+)'/g) || []
  const keys = keyMatches.map(s => s.replace(/.*'([^']+)'.*/, '$1'))
  if (keys.length !== 1 || keys[0] !== KEY) bad.push('pluginCredentials 字段数不是 1 或字段名变了')
  if (decls.length < 1) bad.push('pluginCredentials 结构异常')
  if (cr.indexOf("const COLLECTION = 'plugin_credentials'") < 0) bad.push('凭据集合名变了')
  if (cr.indexOf('return MEMORY.get') < 0 && cr.indexOf('async function read') < 0) bad.push('读取链路异常')

  // ④ 运行时强制校验凭据名，凭据只由主程序注入
  const rt = files[F.runtime] || ''
  if (rt.indexOf('if (String(s.credential || \'\') !== net.credential)') < 0) bad.push('运行时丢了凭据名一致性校验')
  if (rt.indexOf('o.credentialFor(net.credential)') < 0) bad.push('运行时不再按 manifest 凭据名取值')
  if (rt.indexOf('appKey: key') < 0) bad.push('运行时不再把明文注入 HTTP')
  if (!/HTTP_CREDENTIAL_FORBIDDEN/.test(rt)) bad.push('凭据名不一致时不再 fail-closed')
  if (!/SHOWAPI_CREDENTIAL_MISSING/.test(rt)) bad.push('缺 Key 时不再 fail-closed')

  // ⑤ 两个执行入口都从 pluginCredentials 取值，绝不硬编码 Key
  const br = files[F.bridge] || ''
  const ac = files[F.actions] || ''
  if (br.indexOf('creds.valueFor(db, credCtx, name)') < 0) bad.push('QQ 桥接层不再走 pluginCredentials.valueFor')
  if (ac.indexOf('creds.valueFor(coll, user, name)') < 0) bad.push('插件中心 action 不再走 pluginCredentials.valueFor')
  if (/credentialFor:\s*(async\s*)?\(\)\s*=>\s*'/.test(br + ac)) bad.push('凭据读取器疑似返回固定明文串')

  // ⑥ 三张旧服务卡里不得混进第二把 ShowAPI Key
  const sk = files[F.serviceKeys] || ''
  if (/showapiAppKey|ShowAPI/i.test(sk)) bad.push('service_keys 三张卡里混入了 ShowAPI 凭据')

  // ⑦ 两处 UI 同源 + 如实写明「15 个插件共用一把 Key」
  const up = files[F.uiPlugins] || ''
  const ua = files[F.uiAi] || ''
  for (const [label, ui] of [['插件中心', up], ['AI 助手', ua]]) {
    if (ui.indexOf('plugin/runtime/credential/get') < 0) bad.push(label + ' 不再读同一组凭据 action')
    if (ui.indexOf('plugin/runtime/credential/set') < 0) bad.push(label + ' 不再写同一组凭据 action')
    if (ui.indexOf('plugin/runtime/credential/test') < 0) bad.push(label + ' 不再用同一自检 action')
    if (ui.indexOf('七用') >= 0 || ui.indexOf('十一用') >= 0) bad.push(label + ' 仍写着七用/十一用旧口径')
    if (ui.indexOf('十五用') < 0) bad.push(label + ' 没写明「填一次即可十五用」')
    if (ui.indexOf('15 个') < 0 && ui.indexOf('共 15') < 0) bad.push(label + ' 没写明 15 个插件')
  }
  for (const id of EXPECTED) {
    if (up.indexOf(id) < 0) bad.push('插件中心徽标清单漏了 ' + id)
  }
  return { ok: bad.length === 0, bad }
}

function collectFiles() {
  const ids = fs.readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter(e => e.isDirectory() && fs.existsSync(path.join(PLUGINS_DIR, e.name, 'manifest.json')))
    .map(e => e.name).sort()
  const files = { __pluginIds: ids }
  for (const id of ids) {
    files['manifest:' + id] = fs.readFileSync(path.join(PLUGINS_DIR, id, 'manifest.json'), 'utf8')
    files['index:' + id] = fs.readFileSync(path.join(PLUGINS_DIR, id, 'index.js'), 'utf8')
  }
  for (const rel of Object.values(F)) files[rel] = read(rel)
  return { ids, files }
}

function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点没找到：' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

async function main() {
  section('A 真实目录与源码逐字审计')
  const { ids, files } = collectFiles()
  ok('A1 插件目录提取数 > 0 且恰好 15 个', ids.length > 0 && ids.length === 15, ids)
  ok('A2 15 个插件目录名与清单逐字一致', ids.join('|') === EXPECTED.join('|'), ids)

  const a = audit(files)
  ok('A3 全链路共用同一把 showapiAppKey（manifest / 入口 / 真源 / 运行时 / 双入口 / UI）',
    a.ok === true, a.bad)

  section('B 凭据真源真跑（require 真模块，不连库）')
  const creds = require(CREDS)
  ok('B1 CREDENTIALS 只有一项且是 showapiAppKey',
    Array.isArray(creds.CREDENTIALS) && creds.CREDENTIALS.length === 1 &&
    creds.CREDENTIALS[0].key === KEY && creds.ALL_KEYS.length === 1, creds.ALL_KEYS)
  ok('B2 BY_KEY 只有一个键，未知字段一律不认',
    Object.keys(creds.BY_KEY).join('|') === KEY && creds.BY_KEY.otherKey === undefined)
  ok('B3 publicView 只回一个字段且只给掩码 / 长度，不回明文',
    (() => {
      const v = creds.publicView({ values: { showapiAppKey: '0123456789abcdef0123456789abcdef' } },
        { botAppId: '1903406947' })
      return v.fields.length === 1 && v.fields[0].key === KEY &&
        v.fields[0].hasValue === true && v.fields[0].mask.indexOf('abcdef') < 0 &&
        JSON.stringify(v).indexOf('0123456789abcdef0123456789abcdef') < 0
    })())
  ok('B4 valueFor 未知凭据名返回空串（fail-closed）',
    (await creds.valueFor(() => ({ findOne: async () => null }), { uid: 'u', botAppId: 'b' }, 'otherKey')) === '')
  ok('B5 缺 botAppId 直接返回空（不回退环境变量 / 系统共享 Key）',
    (await creds.valueFor(() => { throw new Error('不该查库') }, { uid: 'u' }, KEY)) === '')

  section('C 两处配置入口同源与说明如实')
  const up = files[F.uiPlugins], ua = files[F.uiAi]
  const plgActions = (up.match(/plugin\/runtime\/credential\/\w+/g) || [])
  const aiActions = (ua.match(/plugin\/runtime\/credential\/\w+/g) || [])
  const common = ['plugin/runtime/credential/get', 'plugin/runtime/credential/set', 'plugin/runtime/credential/test']
  ok('C1 插件中心 / AI 助手都调同一组 get / set / test',
    common.every(x => plgActions.indexOf(x) >= 0 && aiActions.indexOf(x) >= 0),
    { plg: Array.from(new Set(plgActions)), ai: Array.from(new Set(aiActions)) })
  ok('C2 两处保存都只写 showapiAppKey 一个字段',
    up.indexOf('{ values: { showapiAppKey: key } }') >= 0 &&
    ua.indexOf('showapiAppKey') >= 0 && /clear:\s*\[\s*'showapiAppKey'\s*\]/.test(up))
  ok('C3 后端三个凭据 action 全在同一文件、全要求登录态',
    /reg\('plugin\/runtime\/credential\/get'/.test(files[F.actions]) &&
    /reg\('plugin\/runtime\/credential\/set'/.test(files[F.actions]) &&
    /reg\('plugin\/runtime\/credential\/test'/.test(files[F.actions]) &&
    /guard\(user\)/.test(files[F.actions]))

  section('D 运行时真跑：15 个插件逐一直调 makeRequestJson（不连公网）')
  const RT = require(path.join(ROOT, 'server/src/pluginRuntime'))
  const names = [], keys = [], seenPaths = [], allLogs = []
  for (const id of ids) {
    const mf = JSON.parse(files['manifest:' + id])
    const logs = []
    const fn = RT.makeRequestJson(mf, {
      http: {
        requestJson: async spec => {
          keys.push(spec.appKey); seenPaths.push(spec.path)
          return { ok: true, data: {}, statusCode: 200, bytes: 1, ms: 1 }
        }
      },
      credentialFor: async name => { names.push(name); return 'LIVE_KEY_SENTINEL' }
    }, logs)
    const r = await fn({
      path: mf.network.allowPaths[0], method: 'POST',
      credential: mf.network.credential, form: {}
    })
    if (!r.ok) throw new Error('D 段真跑被拒：' + id + ' ' + JSON.stringify(r.error))
    allLogs.push(...logs)
  }
  ok('D1 15 个插件都按同一个凭据名取到同一把 Key，且请求都落在声明白名单内',
    names.length === 15 && names.every(n => n === KEY) &&
    keys.length === 15 && keys.every(k => k === 'LIVE_KEY_SENTINEL') &&
    seenPaths.length === 15,
    { names: Array.from(new Set(names)), keys: Array.from(new Set(keys)), paths: seenPaths.length })
  const mf0 = JSON.parse(files['manifest:' + ids[0]])
  const fnBad = RT.makeRequestJson(mf0, {
    http: { requestJson: async () => { throw new Error('不该发出请求') } },
    credentialFor: async name => { names.push(name); return 'LIVE_KEY_SENTINEL' }
  }, [])
  const rBad = await fnBad({ path: mf0.network.allowPaths[0], credential: 'otherKey' })
  ok('D2 插件声明别的凭据名 → HTTP_CREDENTIAL_FORBIDDEN（fail-closed）',
    rBad.ok === false && rBad.error.code === 'HTTP_CREDENTIAL_FORBIDDEN', rBad.error)
  const fnNoKey = RT.makeRequestJson(mf0, {
    http: { requestJson: async () => { throw new Error('不该发出请求') } },
    credentialFor: async () => ''
  }, [])
  const rNoKey = await fnNoKey({ path: mf0.network.allowPaths[0], credential: KEY })
  ok('D3 没配 Key → SHOWAPI_CREDENTIAL_MISSING，一发请求都不发',
    rNoKey.ok === false && rNoKey.error.code === 'SHOWAPI_CREDENTIAL_MISSING', rNoKey.error)
  ok('D4 运行日志不含整串明文 Key（只记路径与结果码）',
    allLogs.length === 15 && JSON.stringify(allLogs).indexOf('LIVE_KEY_SENTINEL') < 0)

  section('M 变异翻红（真跑审计器，改一处必被抓）')
  const M = [
    ['M1 某个插件 manifest 改用第二把 Key', f => Object.assign({}, f, {
      'manifest:acrostic-showapi': f['manifest:acrostic-showapi'].replace('"credential": "showapiAppKey"', '"credential": "anotherKey"')
    }), r => r.bad.some(x => x.indexOf('manifest 凭据名') >= 0)],
    ['M2 某个插件入口把 CREDENTIAL 改成别的', f => Object.assign({}, f, {
      'index:acrostic-showapi': replaceOnce(f['index:acrostic-showapi'], "const CREDENTIAL = 'showapiAppKey'", "const CREDENTIAL = 'otherKey'", 'M2')
    }), r => r.bad.some(x => x.indexOf('CREDENTIAL 常量异常') >= 0)],
    ['M3 凭据真源偷偷加第二个字段', f => Object.assign({}, f, {
      [F.creds]: replaceOnce(f[F.creds], "    key: 'showapiAppKey', label: 'ShowAPI AppKey', secret: true,",
        "    key: 'showapiAppKey', label: 'ShowAPI AppKey', secret: true,\n  },\n  {\n    key: 'secondKey', label: '第二把 Key', secret: true,", 'M3')
    }), r => r.bad.some(x => x.indexOf('字段数不是 1') >= 0)],
    ['M4 运行时删掉凭据名一致性校验', f => Object.assign({}, f, {
      [F.runtime]: f[F.runtime].replace("if (String(s.credential || '') !== net.credential) {", 'if (false) {')
    }), r => r.bad.some(x => x.indexOf('凭据名一致性校验') >= 0)],
    ['M5 QQ 桥接层改成返回固定明文 Key', f => Object.assign({}, f, {
      [F.bridge]: replaceOnce(f[F.bridge], '(name => creds.valueFor(db, credCtx, name))', "(() => '0123456789abcdef')", 'M5')
    }), r => r.bad.some(x => x.indexOf('不再走 pluginCredentials.valueFor') >= 0)],
    ['M6 插件中心文案退回「七用」', f => Object.assign({}, f, {
      [F.uiPlugins]: replaceOnce(f[F.uiPlugins], '填一次即可十五用', '填一次即可七用', 'M6')
    }), r => r.bad.some(x => x.indexOf('七用') >= 0)],
    ['M7 插件中心徽标漏列一个插件', f => Object.assign({}, f, {
      [F.uiPlugins]: replaceOnce(f[F.uiPlugins], '<span className="badge">hotwords-showapi</span>', '', 'M7')
    }), r => r.bad.some(x => x.indexOf('徽标清单漏了 hotwords-showapi') >= 0)],
    ['M8 旧服务卡里混入 showapiAppKey', f => Object.assign({}, f, {
      [F.serviceKeys]: f[F.serviceKeys] + "\n// showapiAppKey 混入\n"
    }), r => r.bad.some(x => x.indexOf('service_keys 三张卡') >= 0)],
    ['M9 运行时不再把 Key 注入 HTTP 请求', f => Object.assign({}, f, {
      [F.runtime]: replaceOnce(f[F.runtime], 'appKey: key', "appKey: ''", 'M9')
    }), r => r.bad.some(x => x.indexOf('不再把明文注入 HTTP') >= 0)]
  ]
  for (const [label, mutate, expectBad] of M) {
    const mutated = mutate(files)
    const r = audit(mutated)
    ok(label, r.ok === false && expectBad(r), r.bad)
    mutations++
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 / ' + mutations + ' 组变异 ===')
  if (fail) { console.log('  失败项：' + failures.join('；')); process.exit(1) }
  console.log('  ✅ 15 个在线插件共用同一把 showapiAppKey，零第二凭据')
  process.exit(0)
}

main().catch(e => { console.error('FATAL ' + (e && e.stack || e)); process.exit(1) })
