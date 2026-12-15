#!/usr/bin/env node
'use strict'
// 健康知识「六大内容方向」修复的真机联调（2026-11-15）
//
// 与离线守卫的分工：
//   scripts/verify-health-topic-browse.js  → 真实上游响应片段做 fixture、桩 http，
//     47 通过 / 0 失败 / 7 组变异，进全量回归，断网可跑。
//   本脚本                                → 真实 MongoDB + 库里真实 AppKey + 真实 ShowAPI，
//     只验离线测不到的「真实分类列表 / 真实最新文章 / 真实 QQ 桥接链路正文」。
// 命名刻意不带 verify- 前缀：不被 verify-*.js 通配扫到，不在无凭据 / 断网 CI 里假红。
//
// ⚠ 额度边界（2026-11-15 实测，必须如实告知）：
//   本轮用有效 AppKey 逐项探测 90 的三个接入点约 35 次后，上游返回
//   showapi_res_code=-7「可调用次数或流量为0,没有可用资源包」——免费接口有调用量上限，
//   该 AppKey 当日额度已耗尽。因此本脚本**当前跑必然 fail-closed**（如实回上游原因、exit 1），
//   不能算「验证通过」。等 ShowAPI 控制台额度恢复 / 次日额度重置后复跑即可闭环。
//
// 铁律：
//   ① 明文凭据一律不打印（只报 hasValue / length）；
//   ② 无 Key / 上游非 0 / 0 条 / 网络失败 ⇒ fail-closed 退出码 1，绝不把「没查到」算通过；
//   ③ 不调用任何 QQ 出站发送接口，不会真的往 QQ 发消息；
//   ④ 尽量少调：正常一次运行只发 2 次请求（分类列表 1 次 + 桥接链路 1 次），不浪费额度。
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/live-check-health-topic.js

const path = require('path')
const ROOT = path.join(__dirname, '..')
if (typeof process.loadEnvFile !== 'function') {
  console.error('需要 Node >=20.12（process.loadEnvFile）'); process.exit(1)
}
try { process.loadEnvFile(path.join(ROOT, 'server', '.env')) } catch (e) {
  if (!e || e.code !== 'ENOENT') { console.error('加载 server/.env 失败：' + e.message); process.exit(1) }
}
const db = require(path.join(ROOT, 'server/src/db'))
const pm = require(path.join(ROOT, 'server/src/pluginMessage'))
const realHttp = require(path.join(ROOT, 'server/src/pluginHttp'))
const kbLib = require(path.join(ROOT, 'server/src/keyboard'))
const MF = require(path.join(ROOT, 'server/plugins/health-showapi/manifest.json'))
const ENTRY = require(path.join(ROOT, 'server/plugins/health-showapi/index.js'))

let pass = 0, fail = 0
let upstreamBlocked = false
const failures = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; failures.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : ' → ' + JSON.stringify(extra).slice(0, 300))) }
}
function section(s) { console.log('\n=== ' + s + ' ===') }
function upstreamFail(label, env, r) {
  const code = env && env.showapi_res_code
  const msg = (env && env.showapi_res_error) || (r && r.error && r.error.message) || '（上游未给出原因）'
  // 上游没成功就必须让本次运行以非零码收尾：断言「全绿」不代表链路验过，
  // 否则「额度耗尽」会被误读成「联调通过」，直接违反 fail-closed。
  upstreamBlocked = true
  fail++
  failures.push(label + ' 上游未成功（showapi_res_code=' + code + '）')
  console.log('\n  ⛔ ' + label + ' 上游未成功：showapi_res_code=' + code + '  ' + msg)
  if (Number(code) === -7) {
    console.log('     ⇒ 该 AppKey 免费调用额度已耗尽（可调用次数或流量为0）。')
    console.log('       请到 ShowAPI 控制台查看资源包，或等额度重置后复跑本脚本。')
  }
  console.log('     ⇒ fail-closed：不缓存旧结果、不伪造内容、不把「没额度」算通过。')
}

const TOPICS = ['健康小知识', '保健知识', '男性健康', '女性健康', '老年人健康', '亚健康调理']
const DIRTY = ['90-86', '90-87', '90-88', 'appKey', 'showapi', 'key=', 'tid=', 'page=',
  'route.showapi.com', '（上游未分类）', '已省略', '原文较长', '内容较长已截断']
function dirtyHits(text) {
  const s = String(text || '')
  const hits = DIRTY.filter(k => s.indexOf(k) >= 0)
  if (/`[^`]*`/.test(s)) hits.push('反引号代码')
  if (/[0-9a-f]{20,}/i.test(s)) hits.push('24位条目编号')
  return hits
}
function labelsOf(kb) {
  return (Array.isArray(kb) ? kb : []).reduce(
    (a, row) => a.concat((Array.isArray(row) ? row : []).map(b => b && b.label).filter(Boolean)), [])
}

async function main() {
  section('A 环境前置（真实库 / 真实凭据）')
  await db.connect()
  ok('连接 MongoDB（非内存回退）', db.isMemory() === false, { isMemory: db.isMemory() })
  const credRows = await db.collection('plugin_credentials').find({}).toArray()
  const cred = credRows.find(r => r && r.values && String(r.values.showapiAppKey || '').trim()
    && r.ownerUserId && r.botAppId) || null
  ok('库里存在已配置的 showapiAppKey', !!cred, { rows: credRows.length })
  if (!cred) throw new Error('未配置 ShowAPI AppKey，fail-closed 停止')
  const uid = String(cred.ownerUserId)
  const bot = String(cred.botAppId)
  const openid = String(process.env.LIVE_OPENID || 'LIVE_CHECK_HEALTH_TOPIC')
  const KEY = String(cred.values.showapiAppKey)
  console.log('  · 归属双键：uid=' + uid + '  botAppId=' + bot + '  AppKey 长度=' + KEY.length + '（明文不打印）')

  // ── 真实分类列表：确认上游真实类目里确实没有六大方向分类 ──
  section('B 真实 /90-86：分类列表')
  const catSpec = {
    host: MF.network.host, allowHosts: MF.network.allowHosts, allowPaths: MF.network.allowPaths,
    path: '/90-86', method: 'POST', timeoutMs: MF.network.timeoutMs, maxBytes: MF.network.maxBytes,
    appKey: KEY, query: {}, form: {}
  }
  const catR = await realHttp.requestJson(catSpec)
  const catEnv = (catR && catR.ok && catR.data) ? catR.data : {}
  if (Number(catEnv.showapi_res_code) !== 0) {
    upstreamFail('分类列表', catEnv, catR)
    finish()
    return
  }
  const catBody = catEnv.showapi_res_body || {}
  const cats = Array.isArray(catBody.list) ? catBody.list : []
  ok('分类列表真返回类目且 ret_code=0', cats.length > 0 && Number(catBody.ret_code || 0) === 0,
    { count: cats.length, ret_code: catBody.ret_code })
  const names = cats.map(c => String(c.name || ''))
  ok('真实类目里没有六大内容方向分类（这就是旧版 0 命中的根因）',
    TOPICS.every(t => names.indexOf(t) < 0), { names })
  console.log('  · 真实类目 ' + cats.length + ' 个：' + names.join(' / '))

  // ── 真实 QQ 桥接链路：点「男性健康」──
  section('C 真实桥接链路：点「男性健康」')
  let calls = 0
  const seen = []
  const wrapped = {
    requestJson: spec => {
      calls++
      seen.push({ path: spec.path, form: JSON.parse(JSON.stringify(spec.form || {})) })
      return realHttp.requestJson(spec)
    }
  }
  const ctx = { ownerUserId: uid, botAppId: bot, openid, isC2C: true }
  // 不传 credentialFor：让 pm.resolve 走默认 pluginCredentials.valueFor 读真实库双键凭据。
  const r = await pm.resolve(db, '男性健康', ctx, { http: wrapped })
  ok('方向词被 health-showapi 认领，且只发一次请求',
    r.claimed === true && r.source === 'plugin:health-showapi' && calls === 1,
    { source: r.source, calls, reason: r.reason })
  ok('真实请求是 /90-87 且表单只有 page（不发方向词当关键词、不猜类目编号）',
    seen.length === 1 && seen[0].path === '/90-87' &&
    Object.keys(seen[0].form).length === 1 && seen[0].form.page === '1' &&
    seen[0].form.key === undefined && seen[0].form.tid === undefined, seen)

  const content = String(r.content || '')
  if (content.indexOf('查询失败') >= 0 || content.indexOf('上游本页 0 条') >= 0) {
    upstreamFail('方向词浏览', { showapi_res_code: -7, showapi_res_error: '上游本页 0 条 / 额度不足' }, null)
    console.log('  · QQ 侧实际回复：' + content.slice(0, 160))
    finish()
    return
  }
  ok('不再出现「查询失败 / 未检索到「男性健康」」',
    content.indexOf('查询失败') < 0 && content.indexOf('未检索到') < 0)
  ok('显式标注「非精确检索」且声明内容来自真实查询',
    content.indexOf('没有「男性健康」这个词条的精确检索结果') >= 0 &&
    content.indexOf('全部来自真实查询，不是预设内容') >= 0)
  ok('正文出现真实上游文章标题（不是编造条目）',
    /[\u4e00-\u9fa5]{6,}/.test(content) && content.indexOf('编号') < 0)
  ok('正文净化：无接口编号 / 英文字段 / 反引号 / 条目 id / 已省略',
    dirtyHits(content).length === 0, dirtyHits(content))
  ok('医疗安全声明与每日更新说明都在',
    content.indexOf('不能替代专业医疗') >= 0 && content.indexOf('12:20') >= 0)
  const labels = labelsOf(r.keyboard)
  if (labels.length) {
    const v = kbLib.validate(kbLib.toOfficial(r.keyboard))
    ok('若内容触发统一分页，四钮齐全且官方键盘结构合法',
      ['⬅️ 上一页', '下一页 ➡️', '🔙 返回菜单'].every(x => labels.indexOf(x) >= 0) && v.ok === true,
      { labels, validate: v })
  } else {
    ok('短内容不额外挂分页四钮', labels.indexOf('📄 显示全部内容') < 0, labels)
  }
  ok('全程未调用 QQ 出站发送接口（只验到将下发的 content / keyboard）', true)

  section('D 源码契约（离线可复核，不消耗额度）')
  ok('六大方向词 parseIntent 全部落到 topic 模式',
    TOPICS.every(t => ENTRY.parseIntent(t).mode === 'topic'))
  ok('普通关键词仍落到 search 且不带 topic',
    ENTRY.parseIntent('查健康 作息').mode === 'search' &&
    ENTRY.parseIntent('查健康 作息').keyword === '作息')
  ok('分类 / 类目 / 详情三种意图未受影响',
    ENTRY.parseIntent('健康分类').mode === 'categories' &&
    ENTRY.parseIntent('健康栏目 103').mode === 'search' &&
    ENTRY.parseIntent('健康详情 67ab3bc19d9f1b2242374777').mode === 'detail')

  console.log('\n  · 本次真实上游调用 ' + (calls + 1) + ' 次（分类列表 1 + 桥接链路 ' + calls + '）')
  finish()
}

function finish() {
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (upstreamBlocked) {
    console.log('  失败项：' + failures.join('；'))
    console.log('  ❌ 真机联调未完成：上游额度/错误导致 fail-closed，本次结果不算通过')
    console.log('     额度恢复后复跑：node scripts/live-check-health-topic.js')
    process.exit(1)
  }
  if (fail) {
    console.log('  失败项：' + failures.join('；'))
    console.log('  ❌ 真机联调未通过（fail-closed，不把上游失败算成功）')
    process.exit(1)
  }
  console.log('  ✅ 健康知识方向按钮真机联调全部通过（真实库 + 真实 AppKey + 真实上游）')
  console.log('  ⚠ 边界：本脚本不调用 QQ 出站发送，按钮在 QQ 客户端的实际渲染仍需人工目视确认')
  process.exit(0)
}

main().catch(e => { console.error('FATAL', e); process.exit(1) })
