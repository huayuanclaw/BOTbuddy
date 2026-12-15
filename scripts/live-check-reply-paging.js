'use strict'
// QQ 长内容「分页 / 展开 / 返回」真机联调脚本（2026-11-15）
//
// 与离线守卫的分工：
//   scripts/verify-reply-paging.js → 插件与上游全打桩，零公网请求，进全量回归。
//   本脚本                         → 真实 MongoDB + 真实 AppKey + 真实 ShowAPI 上游，
//                                    只验离线守卫测不到的「真数据长度 / 真屏数 /
//                                    真键盘官方结构 / 真实重复调用次数 / 真正文净化」。
// 命名刻意不带 verify- 前缀：不会被离线全量回归的 verify-*.js 通配扫到，
// 也就不会在断网 CI / 无凭据环境里假红。
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/live-check-reply-paging.js ["解梦 蛇"]
// 可选环境变量：LIVE_UID / LIVE_BOT / LIVE_OPENID（缺省时自动从 plugin_credentials 发现）
//
// 铁律：
//   ① 明文凭据一律不打印（只报 hasValue / length）；
//   ② 上游 0 条 / 网络失败 / 未配 Key ⇒ fail-closed 退出码 1，绝不把「没查到」算通过；
//   ③ 只读业务链路，不调用任何 QQ 出站发送接口，不会真的往 QQ 发消息。

const path = require('path')
const ROOT = path.join(__dirname, '..')

// 与 server/src/index.js 完全同序：必须在 require('./db') 之前加载 .env，
// 否则 db.js 顶层会把 MONGO_URI 读成默认的 127.0.0.1，静默连错库。
if (typeof process.loadEnvFile !== 'function') {
  console.error('需要 Node ≥20.12（process.loadEnvFile）')
  process.exit(1)
}
try { process.loadEnvFile(path.join(ROOT, 'server', '.env')) } catch (e) {
  if (!e || e.code !== 'ENOENT') { console.error('加载 server/.env 失败：' + e.message); process.exit(1) }
}

const db = require(path.join(ROOT, 'server/src/db'))
const pm = require(path.join(ROOT, 'server/src/pluginMessage'))
const paging = require(path.join(ROOT, 'server/src/replyPaging'))
const kbLib = require(path.join(ROOT, 'server/src/keyboard'))
const realHttp = require(path.join(ROOT, 'server/src/pluginHttp'))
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

function labelsOf(r) {
  const rows = Array.isArray(r.keyboard) ? r.keyboard : []
  return rows.reduce((a, row) => a.concat((Array.isArray(row) ? row : []).map(b => b && b.label).filter(Boolean)), [])
}
function datasOf(r) {
  const rows = Array.isArray(r.keyboard) ? r.keyboard : []
  return rows.reduce((a, row) => a.concat((Array.isArray(row) ? row : []).map(b => b && b.data)), [])
}
function screenOf(r) {
  const m = String((r && r.content) || '').match(/第\s*(\d+)\s*\/\s*(\d+)\s*屏/)
  return m ? { page: Number(m[1]), total: Number(m[2]) } : null
}
// 用户点名要清掉的实现细节；真数据下也必须一个都不出现在 QQ 正文里
const DIRTY = ['1601-2', 'showapi_res_body', 'appKey', '（上游未分类）', '已省略', '原文较长', '内容较长已截断']
function dirtyHits(text) {
  const s = String(text || '')
  const hits = DIRTY.filter(k => s.indexOf(k) >= 0)
  if (/`[^`]*`/.test(s)) hits.push('反引号代码')
  if (/\b[A-Za-z_]{4,}\s*=/.test(s)) hits.push('英文字段赋值式')
  return hits
}

async function main() {
  const keyword = String(process.argv[2] || '解梦 蛇').trim()

  section('A 环境前置（真实库 / 真实凭据）')
  await db.connect()
  ok('连接 MongoDB（非内存回退）', db.isMemory() === false, { isMemory: db.isMemory() })

  const credRows = await db.collection('plugin_credentials').find({}).toArray()
  const cred = credRows.find(r => r && r.values && String(r.values.showapiAppKey || '').trim()
    && r.ownerUserId && r.botAppId) || null
  ok('库里存在已配置的 showapiAppKey', !!cred, { rows: credRows.length })
  if (!cred) throw new Error('未配置 ShowAPI AppKey，fail-closed 停止')

  const uid = String(process.env.LIVE_UID || cred.ownerUserId)
  const bot = String(process.env.LIVE_BOT || cred.botAppId)
  const openid = String(process.env.LIVE_OPENID || 'LIVE_CHECK_PAGING')
  const botRow = await db.collection('user_bots').findOne({ appId: bot })
  ok('该机器人在 user_bots 有绑定记录', !!botRow, { botAppId: bot })
  console.log('  · 归属双键：uid=' + uid + '  botAppId=' + bot + '  AppKey 长度='
    + String(cred.values.showapiAppKey).length + '（明文不打印）')

  // 包一层真实 http：既能计数，又不改任何请求参数（走的仍是 pluginHttp 真实实现）
  let calls = 0
  const wrapped = { requestJson: (...a) => { calls++; return realHttp.requestJson(...a) } }
  const ctx = { ownerUserId: uid, botAppId: bot, openid, isC2C: true }
  const opts = { http: wrapped }

  section('B 真实长内容首屏')
  const beforeFirst = calls
  const first = await pm.resolve(db, keyword, ctx, opts)
  ok('插件认领成功', first.claimed === true && first.reason === 'claimed',
    { claimed: first.claimed, reason: first.reason, pluginId: first.pluginId })
  ok('确实真调了一次上游', calls - beforeFirst === 1, { delta: calls - beforeFirst })
  const total = (String(first.content || '').match(/共\s*(\d+)\s*条/) || [])[1]
  ok('上游返回了真实条目（非 0 条 / 非 mock）', Number(total) > 0, { total: total || null })
  if (!Number(total)) throw new Error('上游返回 0 条，fail-closed 停止（不把「没查到」算通过）')

  const sc0 = screenOf(first)
  ok('首屏带纯中文屏号且确实多屏', !!sc0 && sc0.page === 1 && sc0.total >= 2, sc0)
  const L0 = labelsOf(first)
  ok('统一四钮齐全且顺序固定', JSON.stringify(L0) === JSON.stringify(
    ['⬅️ 上一页', '下一页 ➡️', '📄 显示全部内容', '🔙 返回菜单']), L0)
  const D0 = datasOf(first)
  ok('返回菜单复用既有「帮助」口令', D0.indexOf('帮助') >= 0, D0)
  const official = kbLib.toOfficial(first.keyboard)
  const v0 = kbLib.validate(official)
  ok('键盘转官方结构后校验通过', v0.ok === true, v0)
  ok('官方键盘 2 行 4 钮', v0.rows === 2 && v0.buttons === 4, v0)
  ok('首屏正文已净化（无接口编号/英文字段/省略尾注）', dirtyHits(first.content).length === 0,
    dirtyHits(first.content))

  section('C 翻页 / 展开 / 收起（零重复真调）')
  const baseCalls = calls
  const steps = [
    { cmd: '下一页', expectPage: 2 },
    { cmd: '显示全部内容', expectPage: 1 },
    { cmd: '下一页', expectPage: 2 },
    { cmd: '收起内容', expectPage: 1 },
    { cmd: '上一页', expectPage: 1 }
  ]
  const seen = {}
  for (const s of steps) {
    const b = calls
    const r = await pm.resolve(db, s.cmd, ctx, opts)
    seen[s.cmd + (seen[s.cmd] ? '2' : '')] = r
    const sc = screenOf(r)
    ok(s.cmd + '：认领且 reason=paging', r.claimed === true && r.reason === 'paging',
      { claimed: r.claimed, reason: r.reason })
    ok(s.cmd + '：屏号正确（第 ' + s.expectPage + ' 屏）', !!sc && sc.page === s.expectPage, sc)
    ok(s.cmd + '：上游零重复真调', calls - b === 0, { delta: calls - b })
    ok(s.cmd + '：正文已净化', dirtyHits(r.content).length === 0, dirtyHits(r.content))
    const v = kbLib.validate(kbLib.toOfficial(r.keyboard))
    ok(s.cmd + '：官方键盘校验通过且 ≤5 行', v.ok === true && v.rows <= 5, v)
  }
  const showAll = seen['显示全部内容']
  const collapse = seen['收起内容']
  ok('展开后按钮变为「📄 收起内容」', labelsOf(showAll).indexOf('📄 收起内容') >= 0, labelsOf(showAll))
  ok('收起后按钮还原「📄 显示全部内容」', labelsOf(collapse).indexOf('📄 显示全部内容') >= 0, labelsOf(collapse))
  const scFull = screenOf(showAll), scBrief = screenOf(collapse)
  ok('完整视图屏数 ≥ 默认视图屏数', !!scFull && !!scBrief && scFull.total >= scBrief.total,
    { full: scFull, brief: scBrief })
  ok('整个交互序列上游真调次数为 0', calls - baseCalls === 0, { delta: calls - baseCalls })

  section('D 完整视图确实收录无省略原文')
  const sess = paging.load(ctx)
  ok('会话缓存仍有效', !!sess && Array.isArray(sess.brief) && Array.isArray(sess.full))
  if (sess && sess.full) {
    const briefLen = sess.brief.join('').length
    const fullLen = sess.full.join('').length
    ok('完整视图字数严格大于默认视图', fullLen > briefLen, { briefLen, fullLen })
    ok('完整视图不含任何截断/省略尾注', dirtyHits(sess.full.join('')).length === 0,
      dirtyHits(sess.full.join('')))
    ok('每屏均不超过分屏上限', sess.full.every(x => x.length <= paging.SCREEN_MAX),
      { max: paging.SCREEN_MAX, lens: sess.full.map(x => x.length) })
  }

  section('E 会话隔离 fail-closed')
  const otherBot = await pm.resolve(db, '下一页', Object.assign({}, ctx, { botAppId: '__OTHER_BOT__' }), opts)
  ok('跨机器人取不到会话', otherBot.claimed === false && otherBot.reason === 'paging-session-expired',
    { claimed: otherBot.claimed, reason: otherBot.reason })
  const otherUser = await pm.resolve(db, '下一页', Object.assign({}, ctx, { openid: '__OTHER_OPENID__' }), opts)
  ok('跨会话对象取不到会话', otherUser.claimed === false && otherUser.reason === 'paging-session-expired',
    { claimed: otherUser.claimed, reason: otherUser.reason })

  section('F 短内容不误加分页钮 + 周期键盘仍合法 + 返回选星座闭环')
  const starCtx = Object.assign({}, ctx, { openid: openid + '_STAR' })
  const star = await pm.resolve(db, '白羊座', starCtx, opts)
  ok('星座运势被认领', star.claimed === true && star.pluginId === 'horoscope-showapi',
    { claimed: star.claimed, pluginId: star.pluginId })
  const starLabels = labelsOf(star)
  ok('五个周期按钮都在', ['今日运势', '明日运势', '本周运势', '本月运势', '本年度运势']
    .every(x => starLabels.indexOf(x) >= 0), starLabels)
  // 2026-11-15 续6：结果页新增独立末行「🔮 星座运势」，点它回 12 星座选择页换星座
  ok('结果页末行有「🔮 星座运势」返回选星座按钮', starLabels.indexOf('🔮 星座运势') >= 0, starLabels)
  ok('返回按钮 data 精确为「星座运势」（静态命令层触发串）',
    datasOf(star).indexOf('星座运势') >= 0, datasOf(star))
  ok('短内容不额外挂分页四钮', starLabels.indexOf('📄 显示全部内容') < 0, starLabels)
  const vs = kbLib.validate(kbLib.toOfficial(star.keyboard))
  ok('结果页键盘官方结构 3 行 6 钮', vs.ok === true && vs.rows === 3 && vs.buttons === 6, vs)
  ok('星座正文无「已省略」', String(star.content || '').indexOf('已省略') < 0)

  // 闭环：点返回钮 → 静态命令层回 12 星座选择页；再点另一个星座 → 真查而非复用旧结果
  const backPage = await catalog.lookupTemplate(db, '星座运势', { botAppId: bot })
  const backOff = backPage && kbLib.toOfficial(backPage.keyboard)
  const backRows = (backOff && backOff.content && backOff.content.rows) || []
  const backBtns = backRows.reduce((n, r) => n + ((r.buttons || []).length), 0)
  ok('点返回钮静态层回到 12 星座选择页（4 行 12 钮）',
    !!backPage && backPage._source === 'custom_command' && backRows.length === 4 && backBtns === 12,
    { source: backPage && backPage._source, rows: backRows.length, btns: backBtns })
  const hb = calls
  const other = await pm.resolve(db, '金牛座', starCtx, opts)
  ok('换一个星座能真查（非复用白羊座结果）',
    other.claimed === true && calls - hb === 1 && String(other.content || '').indexOf('金牛座') >= 0,
    { delta: calls - hb, head: String(other.content || '').slice(0, 60) })

  section('结果')
  console.log('  ' + pass + ' 通过 / ' + fail + ' 失败　｜　真实上游调用 ' + calls + ' 次')
  if (fail) {
    console.log('  失败项：' + failures.join('、'))
    console.log('  ❌ 真机联调未通过')
    process.exit(1)
  }
  console.log('  ✅ 真机联调全部通过（真实库 + 真实 AppKey + 真实上游）')
  console.log('  ⚠ 边界：本脚本不调用 QQ 出站发送，按钮在 QQ 客户端的实际渲染仍需人工目视确认')
  process.exit(0)
}

main().catch(e => {
  console.error('\n联调异常（fail-closed）：' + (e && e.stack ? e.stack : e))
  process.exit(1)
})
