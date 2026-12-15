'use strict'
// 生肖运势 v2「12 生肖直选 + 周期切换 + 返回换生肖」真机联调（2026-11-15）
//
// 与离线守卫的分工：
//   scripts/verify-zodiac-horoscope.js → 插件 / 上游全打桩，82 通过 / 0 失败 / 11 组变异，
//                                        进全量回归，可在断网 CI 跑。
//   本脚本                            → 真实 MongoDB + 真实 AppKey + 真实 ShowAPI 上游，
//                                        只验离线测不到的「真实库旧行幂等迁移 / 真查询参数 /
//                                        真结果正文 / 真键盘官方结构 / 静态层返回不死链」。
// 命名刻意不带 verify- 前缀：不会被离线全量回归的 verify-*.js 通配扫到，
// 也就不会在断网 CI / 无凭据环境里假红。
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/live-check-zodiac-v2.js
// 可选环境变量：LIVE_OPENID（仅决定分页会话隔离用的 openid）
//
// 真实库的坑（2026-11-15 实测）：同一 ownerUserId 名下可以绑定多个 bot，
// 本机就有 1903408736 / 1903406947 两个，且两个都配了 showapiAppKey；
// 但 custom_commands 的生肖 20 行只挂在 1903406947。静态命令层 lookupTemplate
// 按 botAppId 过滤，若联调随便挑一条凭据就会查不到「挑选生肖」→ 误判成死链。
// 因此本脚本强制锁定「既有 AppKey、又确实有 menu_zodiac_horoscope 菜单行」的 bot。
//
// 铁律：
//   ① 明文凭据一律不打印（只报 hasValue / length）；
//   ② 上游失败 / 0 结果 / 未配 Key ⇒ fail-closed 退出码 1，绝不把「没查到」算通过；
//   ③ 不调用任何 QQ 出站发送接口，不会真的往 QQ 发消息；
//   ④ 真实库迁移先记录快照再写，只覆盖「仍是旧四组键盘」的内置行，
//      用户自定义过的键盘一律不碰，写完逐行校验且验证幂等。

const path = require('path')
const ROOT = path.join(__dirname, '..')

// 与 server/src/index.js 完全同序：必须在 require('./db') 之前加载 .env，
// 否则 db.js 顶层会把 MONGO_URI 读成默认的 127.0.0.1，静默连错库。
if (typeof process.loadEnvFile !== 'function') {
  console.error('需要 Node >=20.12（process.loadEnvFile）')
  process.exit(1)
}
try { process.loadEnvFile(path.join(ROOT, 'server', '.env')) } catch (e) {
  if (!e || e.code !== 'ENOENT') { console.error('加载 server/.env 失败：' + e.message); process.exit(1) }
}

const db = require(path.join(ROOT, 'server/src/db'))
const pm = require(path.join(ROOT, 'server/src/pluginMessage'))
const kbLib = require(path.join(ROOT, 'server/src/keyboard'))
const realHttp = require(path.join(ROOT, 'server/src/pluginHttp'))
const zodiac = require(path.join(ROOT, 'server/src/data/zodiacModule'))
const catalog = require(path.join(ROOT, 'server/src/replyCatalog'))

let pass = 0, fail = 0
const failures = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else {
    fail++
    failures.push(name)
    console.log('  ✗ ' + name + (extra === undefined ? '' : ' → ' + JSON.stringify(extra)))
  }
}
function section(s) { console.log('\n=== ' + s + ' ===') }

function labelsOf(kb) {
  return (Array.isArray(kb) ? kb : []).reduce(
    (a, row) => a.concat((Array.isArray(row) ? row : []).map(b => b && b.label).filter(Boolean)), [])
}
function datasOf(kb) {
  return (Array.isArray(kb) ? kb : []).reduce(
    (a, row) => a.concat((Array.isArray(row) ? row : []).map(b => b && b.data)), [])
}
function directCount(kb) {
  return datasOf(kb).filter(d => /^生肖运势 \S+ 今日$/.test(String(d || ''))).length
}
// QQ 用户可见正文里一个都不该出现的实现细节（沿用统一净化口径 + 生肖专有项）
const DIRTY = ['2219-1', 'showapi_res_body', 'sx=', 'needTomorrow', 'needMonth',
  'appKey', '（上游未分类）', '想换周期', '已省略', '原文较长', '内容较长已截断']
function dirtyHits(text) {
  const s = String(text || '')
  const hits = DIRTY.filter(k => s.indexOf(k) >= 0)
  if (/`[^`]*`/.test(s)) hits.push('反引号代码')
  if (/\b[A-Za-z_]{4,}\s*=/.test(s)) hits.push('英文字段赋值式')
  return hits
}
const ZODIAC_12 = ['鼠', '牛', '虎', '兔', '龙', '蛇', '马', '羊', '猴', '鸡', '狗', '猪']

async function main() {
  section('A 环境前置（真实库 / 真实凭据）')
  await db.connect()
  ok('连接 MongoDB（非内存回退）', db.isMemory() === false, { isMemory: db.isMemory() })

  const credRows = await db.collection('plugin_credentials').find({}).toArray()
  const keyed = credRows.filter(r => r && r.values && String(r.values.showapiAppKey || '').trim()
    && r.ownerUserId && r.botAppId)
  ok('库里存在已配置的 showapiAppKey', keyed.length > 0, { rows: credRows.length })

  // 锁定「菜单所在 bot」：静态命令层按 botAppId 查 custom_commands，必须与真调 scope 一致
  const menuRow = await db.collection('custom_commands').findOne({
    module: zodiac.STANDBY_ID, name: '挑选生肖'
  })
  ok('真实库存在生肖菜单行（用于锁定联调 botAppId）', !!menuRow)
  if (!menuRow) throw new Error('真实库无生肖菜单行，无法验证 12 生肖直选页')
  const menuBot = String(menuRow.botAppId || '')
  const cred = keyed.find(r => String(r.botAppId) === menuBot
    && String(r.ownerUserId) === String(menuRow.ownerUserId || '')) || null
  ok('菜单所在 bot 同时配置了 showapiAppKey', !!cred,
    { menuBot, keyedBots: keyed.map(r => String(r.botAppId)) })
  if (!cred) throw new Error('菜单所在 bot 未配 AppKey，fail-closed 停止')

  const uid = String(cred.ownerUserId)
  const bot = String(cred.botAppId)
  const openid = String(process.env.LIVE_OPENID || 'LIVE_CHECK_ZODIAC_V2')
  const botRow = await db.collection('user_bots').findOne({ appId: bot })
  ok('该机器人在 user_bots 有绑定记录', !!botRow, { botAppId: bot })
  console.log('  · 归属双键：uid=' + uid + '  botAppId=' + bot + '  AppKey 长度='
    + String(cred.values.showapiAppKey).length + '（明文不打印）')
  console.log('  · 本机已配 Key 的 bot 共 ' + keyed.length + ' 个，已锁定带生肖菜单的 ' + bot)

  // 包一层真实 http：既能计数 / 捕获官方 query，又不改任何请求参数
  let calls = 0
  const seenQueries = []
  const wrapped = {
    requestJson: (spec) => {
      calls++
      seenQueries.push(JSON.parse(JSON.stringify((spec && spec.query) || {})))
      return realHttp.requestJson(spec)
    }
  }
  const ctx = { ownerUserId: uid, botAppId: bot, openid, isC2C: true }
  const opts = { http: wrapped }

  // ────────────────────────────────────────────────────────────────
  section('B 真实库旧「挑选生肖」行幂等迁移')
  const legacy = await db.collection('custom_commands').find({ name: '挑选生肖' }).toArray()
  ok('真实库存在「挑选生肖」命令行', legacy.length > 0, { rows: legacy.length })
  if (!legacy.length) throw new Error('真实库无「挑选生肖」行，无法验证 12 生肖直选页')

  // 按 { ownerUserId, botAppId } 去重，逐个 scope 触发 ensureChildren（内含幂等升级）
  const scopes = []
  const seenScope = new Set()
  for (const r of legacy) {
    const k = String(r.ownerUserId || '') + '|' + String(r.botAppId || '')
    if (seenScope.has(k)) continue
    seenScope.add(k)
    scopes.push({ ownerUserId: String(r.ownerUserId || ''), botAppId: String(r.botAppId || '') })
  }
  let migrated = 0, alreadyV2 = 0, untouched = 0
  for (const s of scopes) {
    const before = await db.collection('custom_commands').findOne({
      ...s, module: zodiac.STANDBY_ID, name: '挑选生肖'
    })
    const beforeDirect = directCount(before && before.keyboard)
    const wasLegacy = zodiac.LEGACY_GROUP_DATA.every(x => datasOf(before && before.keyboard).indexOf(x) >= 0)
    console.log('  · scope ' + s.ownerUserId + '|' + s.botAppId
      + ' 迁移前：直连按钮=' + beforeDirect + ' 旧四组键盘=' + wasLegacy)

    if (!s.ownerUserId || !s.botAppId) { untouched++; continue }
    await zodiac.ensureChildren(db.collection, s)

    const after = await db.collection('custom_commands').findOne({
      ...s, module: zodiac.STANDBY_ID, name: '挑选生肖'
    })
    if (!after) { untouched++; continue }
    const ds = datasOf(after.keyboard)
    ok('scope ' + s.botAppId + '：升级后含 12 个生肖直连真调串', directCount(after.keyboard) === 12,
      { direct: directCount(after.keyboard), data: ds })
    ok('scope ' + s.botAppId + '：12 个生肖一个不缺',
      ZODIAC_12.every(z => ds.indexOf('生肖运势 ' + z + ' 今日') >= 0), ds)
    ok('scope ' + s.botAppId + '：旧四组下钻按钮已清除',
      zodiac.LEGACY_GROUP_DATA.every(x => ds.indexOf(x) < 0), ds)
    ok('scope ' + s.botAppId + '：末行保留返回子菜单按钮',
      ds.some(d => String(d || '').indexOf('生肖运势馆') >= 0), ds)
    ok('scope ' + s.botAppId + '：说明文字已净化', dirtyHits(after.reply).length === 0,
      dirtyHits(after.reply))
    const v = kbLib.validate(kbLib.toOfficial(after.keyboard))
    ok('scope ' + s.botAppId + '：官方键盘 5 行 13 钮且校验通过',
      v.ok === true && v.rows === 5 && v.buttons === 13, v)

    // 幂等：二次调用不得再改这一行
    const snap = JSON.stringify(after.keyboard)
    const stamp = String(after._updateTime || '')
    await zodiac.ensureChildren(db.collection, s)
    const again = await db.collection('custom_commands').findOne({
      ...s, module: zodiac.STANDBY_ID, name: '挑选生肖'
    })
    ok('scope ' + s.botAppId + '：二次运行键盘不变（幂等）',
      JSON.stringify(again.keyboard) === snap)
    ok('scope ' + s.botAppId + '：二次运行未再写库',
      String(again._updateTime || '') === stamp)

    if (beforeDirect === 12) alreadyV2++
    else if (wasLegacy) migrated++
    else untouched++

    // 模块总量与补齐标记：迁移绝不增删行
    const total = await db.collection('custom_commands').countDocuments({ ...s, module: zodiac.STANDBY_ID })
    ok('scope ' + s.botAppId + '：模块行数仍为 20（未增删）', total === 20, { total })
    const mark = await db.collection('bot_config').findOne({ ...s, type: zodiac.SEEDED_TYPE })
    ok('scope ' + s.botAppId + '：补齐标记仍在', !!mark)
  }
  console.log('  · 迁移统计：本次真升级 ' + migrated + ' 个 scope ／ 已是 v2 '
    + alreadyV2 + ' 个 ／ 非目标未动 ' + untouched + ' 个')

  // ────────────────────────────────────────────────────────────────
  section('C 静态命令层「挑选生肖」真返回 12 生肖页')
  const page = await catalog.lookupTemplate(db, '挑选生肖', { botAppId: bot })
  ok('静态层命中「挑选生肖」', !!page && !!page.content, { source: page && page._source })
  ok('静态层来源为 custom_command', !!page && page._source === 'custom_command')
  ok('静态层键盘即 12 生肖直选', !!page && directCount(page.keyboard) === 12,
    { direct: page && directCount(page.keyboard) })
  ok('静态层正文已净化', !!page && dirtyHits(page.content).length === 0,
    page && dirtyHits(page.content))
  if (!page || directCount(page.keyboard) !== 12) throw new Error('静态层未返回 12 生肖页，链路断裂')

  // ────────────────────────────────────────────────────────────────
  section('D 真实 AppKey 三周期联调（今日 / 明日 / 本月）')
  const cases = [
    { cmd: '生肖运势 马 今日', label: '今日', query: { sx: 'ma' } },
    { cmd: '生肖运势 马 明日', label: '明日', query: { sx: 'ma', needTomorrow: '1' } },
    { cmd: '生肖运势 马 本月', label: '本月', query: { sx: 'ma', needMonth: '1' } }
  ]
  let lastResult = null
  for (const c of cases) {
    const b = calls
    const r = await pm.resolve(db, c.cmd, ctx, opts)
    ok(c.label + '：插件认领成功', r.claimed === true && r.reason === 'claimed',
      { claimed: r.claimed, reason: r.reason, pluginId: r.pluginId })
    ok(c.label + '：确实真调了一次上游', calls - b === 1, { delta: calls - b })
    const q = seenQueries[seenQueries.length - 1]
    ok(c.label + '：官方 query 参数逐字正确', JSON.stringify(q) === JSON.stringify(c.query),
      { got: q, want: c.query })
    ok(c.label + '：返回了真实结果正文（非查询失败 / 非空）',
      !!r.content && r.content.length > 40 && r.content.indexOf('查询失败') < 0
        && r.content.indexOf('未返回') < 0,
      { len: r.content && r.content.length, head: String(r.content || '').slice(0, 60) })
    if (!r.content || r.content.indexOf('查询失败') >= 0) {
      throw new Error(c.label + ' 上游查询失败，fail-closed 停止（不把「没查到」算通过）')
    }
    ok(c.label + '：正文已净化（无接口编号 / 英文字段 / 反引号 / 文字指令）',
      dirtyHits(r.content).length === 0, dirtyHits(r.content))

    const L = labelsOf(r.keyboard)
    ok(c.label + '：结果页含三个周期切换按钮',
      ['🌞 今日运势', '🌙 明日运势', '📅 本月运势'].every(x => L.indexOf(x) >= 0), L)
    ok(c.label + '：结果页含「返回挑选生肖」按钮', L.indexOf('🔙 返回挑选生肖') >= 0, L)
    const D = datasOf(r.keyboard)
    ok(c.label + '：周期按钮 data 可被插件原样认领',
      ['生肖运势 马 今日', '生肖运势 马 明日', '生肖运势 马 本月'].every(x => D.indexOf(x) >= 0), D)
    ok(c.label + '：返回按钮 data 为「挑选生肖」', D.indexOf('挑选生肖') >= 0, D)
    const kv = kbLib.validate(kbLib.toOfficial(r.keyboard))
    ok(c.label + '：官方键盘校验通过且 ≤5 行', kv.ok === true && kv.rows <= 5, kv)
    lastResult = r
  }
  ok('三周期共真调上游 3 次', calls === 3, { calls })

  // ────────────────────────────────────────────────────────────────
  section('E 结果页「返回挑选生肖」不死链 + 换生肖可真查')
  const backData = datasOf(lastResult.keyboard).find(d => d === '挑选生肖')
  ok('结果页确有返回按钮 data', backData === '挑选生肖')
  const backPage = await catalog.lookupTemplate(db, backData, { botAppId: bot })
  ok('点返回后静态层回到 12 生肖页',
    !!backPage && directCount(backPage.keyboard) === 12,
    { source: backPage && backPage._source, direct: backPage && directCount(backPage.keyboard) })
  const hb = calls
  const other = await pm.resolve(db, '生肖运势 龙 今日', ctx, opts)
  ok('换一个生肖点按钮能真查（非复用马的结果）',
    other.claimed === true && calls - hb === 1 && String(other.content || '').indexOf('龙') >= 0,
    { delta: calls - hb, head: String(other.content || '').slice(0, 60) })
  ok('换生肖结果正文同样已净化', dirtyHits(other.content).length === 0, dirtyHits(other.content))

  section('汇总')
  console.log('  ' + pass + ' 通过 / ' + fail + ' 失败　｜　真实上游调用 ' + calls + ' 次')
  if (fail) {
    console.log('  失败项：' + failures.join('；'))
    console.log('  ❌ 生肖运势 v2 真机联调未通过')
    process.exit(1)
  }
  console.log('  ✅ 生肖运势 v2 真机联调全部通过（真实库 + 真实 AppKey + 真实上游）')
  console.log('  ⚠ 边界：本脚本不调用 QQ 出站发送，按钮在 QQ 客户端的实际渲染仍需人工目视确认')
  // MongoDB 连接会长期持有句柄：必须显式退出，否则打印完结果进程仍不结束，
  // 被外层当超时 SIGTERM 杀掉，退出码反而变成 1（与旧 live-check 同口径）。
  process.exit(0)
}

main().catch(e => {
  console.error('\n  ✗ FATAL：' + (e && e.stack ? e.stack : e))
  process.exit(1)
})
