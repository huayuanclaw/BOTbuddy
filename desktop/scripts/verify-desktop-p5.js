#!/usr/bin/env node
// P5 守卫：订阅中心 9 个子页（push / daily / keyword / 公众号 6 页）
//
// 守什么（每条都先自证「检测器有牙齿」，再断言真实文件）：
//   A. 9 个页面文件真实存在，且被 main.tsx 注册（漏注册＝点了白屏）
//   B. import 路径可静态解析（无 tsc 时抓编译级路径错误）
//   C. 每页调用预期 action；**写操作一律走 callAuto**（失败会 toast，不会静默）
//   D. 铁律：
//      · 汇总时间设置必须用**批量** action（digest_cfg_batch），不许逐条 cfg_set
//      · 公众号详情预览必须走 subscribe/digest_preview（与到点同一条渲染器）
//      · 前端不得出现任何「回退系统机器人 / 硬编码 appId」
//      · 不允许空 catch（静默吞错）
//   E. 后端：action 无重复注册；订阅域只按 botAppId（subWhere），缺 appId 用哨兵值
//   F. wx.* 覆盖：新页用到的 API 均在仿真层已实现（未实现会运行时崩）
'use strict'
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '../..')
const D = path.join(ROOT, 'desktop/src')
const S = path.join(ROOT, 'server/src')

let pass = 0
const fails = []
function ok(cond, label) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fails.push(label); console.log('  ❌ ' + label) }
}
function read(p) { return fs.readFileSync(p, 'utf8') }
// 🚨 用字符串感知的剔除器（见 lib/strip-comments.js 头部说明）：
//    正则一把梭会把 `'application/json, text/plain, */*'` 里的 `/*` 当注释开头，
//    把后半截代码整段吃掉 ⇒ 否定类断言变成恒真（假绿）。
const { stripComments, assertStripTrusted } = require('./lib/strip-comments')

// ── 0. 先自证检测器（不是恒 true 的假绿）──
console.log('\n=== 0. 检测器自证 ===')
const EMPTY_CATCH = /catch\s*(\([^)]*\))?\s*\{\s*\}/
ok(EMPTY_CATCH.test('try { x() } catch (e) {}'), '空 catch 检测器自证：违规样本能命中')
ok(!EMPTY_CATCH.test('try { x() } catch (e) { say(e.message) }'), '空 catch 检测器自证：合规样本判否')
const RAW_CALL_WRITE = /(?:^|[^t])\bcall\(\s*'([a-z_]+)\/(add|update|remove|delete|toggle|save|set|create|send|batch|tpl_set)(?:_[a-z]+)?'/
ok(RAW_CALL_WRITE.test("const r = await call('subscribe/add_bili', {})"), '裸 call 写操作检测器自证：能命中')
ok(RAW_CALL_WRITE.test("const r = await call('subscribe/check_now', {})") === false, '裸 call 写操作检测器自证：只读动作（check_now）判否')
ok(!RAW_CALL_WRITE.test("const r = await callAuto('subscribe/add_bili', {})"), '裸 call 写操作检测器自证：callAuto 判否')
// 写操作允许三元/表达式形式的 action 名：callAuto(cond ? 'a/x' : 'a/y', …)
function writeWrapped(src, action) {
  return new RegExp("callAuto\\([\\s\\S]{0,120}?'" + action.replace(/[/]/g, '\\/') + "'").test(src)
}
ok(writeWrapped("await callAuto(this.data.editingId ? 'task/update' : 'task/create', p)", 'task/create'), '三元 callAuto 检测器自证：能命中 task/create')
ok(!writeWrapped("await call('task/create', p)", 'task/create'), '三元 callAuto 检测器自证：裸 call 判否')
const APPID_FALLBACK = /process\.env\.(QQ_APP_ID|QQ_BOT_APP_ID)|bot_demo_1|'1903407841'\s*\|\|/
ok(APPID_FALLBACK.test("const id = '' || process.env.QQ_APP_ID"), 'appId 回退检测器自证：能命中')
ok(!APPID_FALLBACK.test("const id = user.botAppId || '__NO_BOT__'"), 'appId 回退检测器自证：合规判否')

// ── A/B 页面清单 ──
console.log('\n=== A. 9 个子页文件存在 + 已注册 ===')
const PAGES = [
  { file: 'pages/subscribe/Subscribe.page.tsx', route: '/subscribe', name: '订阅列表主页' },
  { file: 'pages/subscribe/SubscribePage.tsx', route: '', name: '(占位，忽略)', skip: true },
  { file: 'pages/subscribe/SubscribePush.page.tsx', route: '/subscribe/push', name: '定时内容推送' },
  { file: 'pages/subscribe/SubscribeDaily.page.tsx', route: '/subscribe/daily', name: '每日早报' },
  { file: 'pages/subscribe/SubscribeKeyword.page.tsx', route: '/subscribe/keyword', name: '关键词订阅' },
  { file: 'pages/subscribe/SubscribeWechat.page.tsx', route: '/subscribe/wechat', name: '公众号列表' },
  { file: 'pages/subscribe/SubscribeWechatAdd.page.tsx', route: '/subscribe/wechat/search', name: '公众号搜索', extra: '/subscribe/wechat/add' },
  { file: 'pages/subscribe/SubscribeWechatDetail.page.tsx', route: '/subscribe/wechat/detail', name: '公众号详情', extra: '/subscribe/wechat/history' }
].filter(p => !p.skip)

const mainSrc = read(path.join(D, 'main.tsx'))
let fileCount = 0
for (const p of PAGES) {
  const abs = path.join(D, p.file)
  const exists = fs.existsSync(abs)
  ok(exists, '存在：' + p.file)
  if (exists) fileCount++
  ok(mainSrc.indexOf("'" + p.route + "'") >= 0, '已注册路由 ' + p.route + '（' + p.name + '）')
  if (p.extra) ok(mainSrc.indexOf("'" + p.extra + "'") >= 0, '已注册路由 ' + p.extra)
}
ok(fileCount === PAGES.length, '全部页面文件真实存在（' + fileCount + '/' + PAGES.length + '）')
// 9 个子页路由总数：push/daily/keyword + wechat 6
const SUB_ROUTES = ['/subscribe/push', '/subscribe/daily', '/subscribe/keyword',
  '/subscribe/wechat', '/subscribe/wechat/search', '/subscribe/wechat/add',
  '/subscribe/wechat/detail', '/subscribe/wechat/history', '/subscribe/wechat/time']
const missingRoute = SUB_ROUTES.filter(r => mainSrc.indexOf("'" + r + "'") < 0)
ok(missingRoute.length === 0, '9 个订阅子页路由全部注册（缺：' + (missingRoute.join(',') || '无') + '）')
ok(/registerRoute\('\/subscribe'/.test(mainSrc), '订阅主页 /subscribe 也已注册（否则子页跳不回来）')
// 自证：把注册行从样本里删掉，上面的判定必须变红
ok(SUB_ROUTES.some(r => mainSrc.replace(/registerRoute\('\/subscribe\/push'[^\n]*\n/, '').indexOf("'" + r + "'") < 0),
  '注册检测器自证：删掉一行注册后能判出缺失')

console.log('\n=== B. import 路径静态解析 ===')
function resolveImport(spec, fromFile) {
  if (!spec.startsWith('.') && !spec.startsWith('@/')) return true
  const base = spec.startsWith('@/') ? path.join(D, spec.slice(2)) : path.resolve(path.dirname(fromFile), spec)
  const cands = [base, base + '.tsx', base + '.ts', base + '.js', base + '.jsx',
    path.join(base, 'index.tsx'), path.join(base, 'index.ts'), path.join(base, 'index.js')]
  return cands.some(c => { try { return fs.statSync(c).isFile() } catch (e) { return false } })
}
const IMPORT_RE = /from\s+['"]([^'"]+)['"]/g
let importCount = 0
const broken = []
for (const p of PAGES) {
  const abs = path.join(D, p.file)
  if (!fs.existsSync(abs)) continue
  const src = read(abs)
  let m
  IMPORT_RE.lastIndex = 0
  while ((m = IMPORT_RE.exec(src))) {
    importCount++
    if (!resolveImport(m[1], abs)) broken.push(p.file + ' → ' + m[1])
  }
}
ok(importCount >= 20, '提取到 import 语句 ' + importCount + ' 条（先自证非空）')
ok(broken.length === 0, '所有本地 import 都能解析到真实文件' + (broken.length ? '：' + broken.join(' / ') : ''))

// ── C 动作契约 ──
console.log('\n=== C. 页面 ↔ action 契约（读操作 call / 写操作 callAuto）===')
const CONTRACT = [
  {
    file: 'pages/subscribe/Subscribe.page.tsx',
    read: ['subscribe/list', 'subscribe/resolve', 'group/list'],
    write: ['subscribe/toggle', 'subscribe/delete', 'subscribe/add_bili', 'subscribe/add_weibo']
  },
  {
    file: 'pages/subscribe/SubscribePush.page.tsx',
    read: ['task/list', 'task/build', 'daily_report2/get'],
    write: ['task/create', 'task/update', 'task/toggle', 'task/delete', 'task/run']
  },
  {
    file: 'pages/subscribe/SubscribeDaily.page.tsx',
    read: ['daily_report2/get', 'daily_report2/generate', 'daily_report2/logs'],
    write: ['daily_report2/save', 'daily_report2/send']
  },
  {
    file: 'pages/subscribe/SubscribeKeyword.page.tsx',
    read: ['keyword_subscribe/config_get', 'keyword_subscribe/list', 'keyword_subscribe/fetch_probe'],
    write: ['keyword_subscribe/config_set', 'keyword_subscribe/add', 'keyword_subscribe/update',
      'keyword_subscribe/remove', 'keyword_subscribe/test_push', 'keyword_subscribe/run_scheduled']
  },
  {
    file: 'pages/subscribe/SubscribeWechat.page.tsx',
    read: ['subscribe/list', 'subscribe/wechatmp_cfg_get', 'subscribe/digest_tpls'],
    write: ['subscribe/wechatmp_cfg_set', 'subscribe/check_now', 'subscribe/toggle', 'subscribe/delete']
  },
  {
    file: 'pages/subscribe/SubscribeWechatAdd.page.tsx',
    read: ['subscribe/wechatmp_search', 'group/list', 'channel/list'],
    write: ['subscribe/add_wechatmp']
  },
  {
    file: 'pages/subscribe/SubscribeWechatDetail.page.tsx',
    read: ['subscribe/detail', 'subscribe/digest_preview', 'subscribe/history'],
    write: ['subscribe/check_now', 'subscribe/digest_send_now', 'subscribe/digest_tpl_set',
      'subscribe/toggle', 'subscribe/delete', 'subscribe/digest_cfg_batch']
  }
]
// shared.tsx 承载了「群 / 频道候选加载」这一公共读取：契约判定把它的源码并进来一起看
// （否则每页都要求重复写一遍 group/list，会把公共逻辑逼回复制粘贴）。
const SHARED = path.join(D, 'pages/subscribe/shared.tsx')
const sharedSrc = fs.existsSync(SHARED) ? stripComments(read(SHARED)) : ''
ok(sharedSrc.length > 100, 'shared.tsx 存在且非空（' + sharedSrc.length + ' 字符）')
ok(sharedSrc.indexOf("'group/list'") >= 0 && sharedSrc.indexOf("'channel/list'") >= 0,
  'shared.tsx 统一加载群与子频道候选（单一实现，四页共用）')

for (const c of CONTRACT) {
  const abs = path.join(D, c.file)
  const src = fs.existsSync(abs) ? stripComments(read(abs)) : ''
  const both = src + '\n' + sharedSrc
  const nm = path.basename(c.file)
  const missRead = c.read.filter(a => both.indexOf("'" + a + "'") < 0)
  const missWrite = c.write.filter(a => !writeWrapped(src, a))
  ok(missRead.length === 0, nm + ' 读操作齐全（缺：' + (missRead.join(',') || '无') + '）')
  ok(missWrite.length === 0, nm + ' 写操作一律 callAuto（缺：' + (missWrite.join(',') || '无') + '）')
  ok(!EMPTY_CATCH.test(src), nm + ' 无空 catch（不静默吞错）')
  const bare = src.match(RAW_CALL_WRITE)
  ok(!bare, nm + ' 无「裸 call 写操作」' + (bare ? '（发现 ' + bare[0].trim() + '）' : ''))
  // 剔除可信自证：剔完仍保留 ≥60% 且关键 token 未丢（防「剔过头 ⇒ 否定断言恒真」）
  const raw = fs.existsSync(abs) ? read(abs) : ''
  const tr = assertStripTrusted(raw, src, ['Page({'], nm)
  ok(tr.ok, nm + ' 剔注释可信（剩余 ' + tr.ratio + '，丢失 token：' + (tr.lost.join(',') || '无') + '）')
}

console.log('\n=== D. 铁律 ===')
const timeSrc = read(path.join(D, 'pages/subscribe/SubscribeWechatDetail.page.tsx'))
ok(/callAuto\('subscribe\/digest_cfg_batch'/.test(timeSrc), '时间设置用**批量** action（写到该目标下全部订阅）')
ok(timeSrc.indexOf("'subscribe/digest_cfg_set'") < 0, '时间设置不调用单条 digest_cfg_set（只改一条会出现「设了 20:00 却早上 8 点也收到」）')
const detailSrc = stripComments(timeSrc)
ok(detailSrc.indexOf("'subscribe/digest_preview'") >= 0, '详情预览走 subscribe/digest_preview（与到点同一渲染器）')
const pushSrc = stripComments(read(path.join(D, 'pages/subscribe/SubscribePush.page.tsx')))
ok(pushSrc.indexOf("'task/build'") >= 0, '定时推送预览走 task/build（与到点执行同一构建器，不自造正文）')
ok(pushSrc.indexOf("'task/run'") >= 0, '定时推送支持立即执行（真发，如实回报 ran）')
ok(/ran\s*===\s*false|d\.ran/.test(pushSrc), '立即执行按 ran 字段如实提示「未真正下发」')
const wechatSrc = stripComments(read(path.join(D, 'pages/subscribe/SubscribeWechat.page.tsx')))
ok(/lastFeedError/.test(wechatSrc) && /lastPushError/.test(wechatSrc), '列表如实展示抓取/发送失败原因（不美化成「已是最新」）')
ok(/hasToken/.test(wechatSrc) && !/token\s*:\s*['"]/.test(wechatSrc), '令牌只回显「是否配过」，不硬编码明文')
const allSubPages = PAGES.map(p => path.join(D, p.file)).filter(f => fs.existsSync(f)).map(read).join('\n')
ok(!/encodeURIComponent\([^)]*(openid|Openid|OpenID)/.test(allSubPages), '订阅子页无 openid urlencode（QQ v2 铁律）')
ok(!APPID_FALLBACK.test(allSubPages), '前端无「回退系统 appId / 硬编码 appId」写法')

console.log('\n=== E. 后端：注册与归属 ===')
const SUB_ACTIONS = ['subscribe/list', 'subscribe/toggle', 'subscribe/delete', 'subscribe/add_bili',
  'subscribe/add_weibo', 'subscribe/add_wechatmp', 'subscribe/resolve', 'subscribe/wechatmp_cfg_get',
  'subscribe/wechatmp_cfg_set', 'subscribe/wechatmp_search', 'subscribe/digest_tpl_set',
  'subscribe/digest_preview', 'subscribe/detail', 'subscribe/check_now', 'subscribe/digest_send_now',
  'subscribe/digest_cfg_set', 'subscribe/digest_cfg_batch', 'subscribe/history', 'subscribe/digest_tpls']
const subActionSrc = stripComments(read(path.join(S, 'actions/subscribe.js')))
const missAct = SUB_ACTIONS.filter(a => subActionSrc.indexOf("reg('" + a + "'") < 0)
ok(missAct.length === 0, '后端 19 个 subscribe/* 全部注册（缺：' + (missAct.join(',') || '无') + '）')
const kwSrc = stripComments(read(path.join(S, 'actions/keyword.js')))
const KW_ACTIONS = ['keyword_subscribe/config_get', 'keyword_subscribe/config_set', 'keyword_subscribe/list',
  'keyword_subscribe/add', 'keyword_subscribe/update', 'keyword_subscribe/remove',
  'keyword_subscribe/test_push', 'keyword_subscribe/fetch_probe', 'keyword_subscribe/run_scheduled']
ok(KW_ACTIONS.every(a => kwSrc.indexOf("reg('" + a + "'") >= 0), '后端 9 个 keyword_subscribe/* 全部注册')
const dailySrc = stripComments(read(path.join(S, 'actions/daily.js')))
const DAY_ACTIONS = ['daily_report2/get', 'daily_report2/save', 'daily_report2/generate', 'daily_report2/send', 'daily_report2/logs']
ok(DAY_ACTIONS.every(a => dailySrc.indexOf("reg('" + a + "'") >= 0), '后端 5 个 daily_report2/* 全部注册')

// action 无重复注册（全仓扫一遍 reg('xxx'）
const actionFiles = fs.readdirSync(path.join(S, 'actions')).filter(f => f.endsWith('.js'))
const seen = {}
const dups = []
for (const f of actionFiles) {
  const src = stripComments(read(path.join(S, 'actions', f)))
  const re = /reg\('([^']+)'/g
  let m
  while ((m = re.exec(src))) {
    if (seen[m[1]]) dups.push(m[1] + '（' + seen[m[1]] + ' & ' + f + '）')
    else seen[m[1]] = f
  }
}
ok(dups.length === 0, '全仓 action 无重复注册（' + Object.keys(seen).length + ' 个' + (dups.length ? '，重复：' + dups.join('；') : '') + '）')
ok(Object.keys(seen).length >= 150, 'action 总数 ' + Object.keys(seen).length + '（≥150）')

ok(/function subWhere\(user/.test(subActionSrc), '订阅域用 subWhere(user…) 单键（botAppId）')
ok(/botAppId:\s*'__NO_BOT__'/.test(subActionSrc), '缺 appId 用 __NO_BOT__ 哨兵（永不命中，不退化成全表）')
ok(!/\.\.\.scope\(user\)/.test(subActionSrc), '订阅域不使用 {ownerUserId,botAppId} 双键（会分裂同一条订阅）')
ok((subActionSrc.match(/subWhere\(user/g) || []).length >= 4, 'subWhere 覆盖 list/detail/toggle/delete/add 等入口')
ok(/botAppId:\s*String\(user\.botAppId/.test(kwSrc) || /kwWhere\(user/.test(kwSrc), '关键词订阅按 botAppId 归属')
ok(/botAppId:\s*String\(user\.botAppId \|\| '__NO_BOT__'\)/.test(dailySrc), '早报配置按 botAppId 归属（含哨兵）')
// 三级判定：MOCK 判失败
ok(/configured\s*===\s*false/.test(subActionSrc) && /message_id/.test(subActionSrc), '订阅发送三级判定（configured + message_id）')
ok(/configured\s*===\s*false/.test(dailySrc) && /message_id/.test(dailySrc), '早报发送三级判定（MOCK 判失败）')
ok(/validCron/.test(kwSrc), '关键词订阅校验 5 段 cron（非法拒收，防静默死订阅）')

// ── F. wx.* 覆盖 ──
console.log('\n=== F. wx.* 覆盖（新页不引入未实现 API）===')
const shimSrc = read(path.join(D, 'wx/index.ts'))
const implemented = new Set()
{
  // 形如 `  name(...) {` 或 `  name: fn` 的键
  const re = /^\s{2}([a-zA-Z_][a-zA-Z0-9_]*)\s*[:(]/gm
  let m
  while ((m = re.exec(shimSrc))) implemented.add(m[1])
}
ok(implemented.size >= 30, '仿真层解析出 ' + implemented.size + ' 个 wx.* 实现（自证非空）')
const wxUse = new Set()
{
  const re = /\bwx\.([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g
  let m
  for (const p of PAGES) {
    const abs = path.join(D, p.file)
    if (!fs.existsSync(abs)) continue
    const src = read(abs)
    while ((m = re.exec(src))) wxUse.add(m[1])
  }
}
ok(wxUse.size > 0, '新页用到 wx.* ' + wxUse.size + ' 个：' + Array.from(wxUse).join(', '))
const missingWx = Array.from(wxUse).filter(k => !implemented.has(k))
ok(missingWx.length === 0, '全部 wx.* 已实现' + (missingWx.length ? '（缺：' + missingWx.join(',') + '）' : ''))

// ── G. 数据源单一真源 ──
console.log('\n=== G. 内容源单一真源 ===')
const dmSrc = read(path.join(D, 'data/daily-modules.ts'))
const taskSrc = stripComments(read(path.join(S, 'actions/tasks.js')))
const DM_KEYS = ['text', 'dailyReport', 'song', 'news', 'wechatMp', 'webSearch', 'direct']
ok(DM_KEYS.every(k => new RegExp("key: '" + k + "'").test(dmSrc)), '前端内容源表含 7 个 key')
const missBackend = DM_KEYS.filter(k => taskSrc.indexOf("'" + k + "'") < 0)
ok(missBackend.length === 0, '后端 buildTaskContent 覆盖同一批 key（缺：' + (missBackend.join(',') || '无') + '）')
ok(/capsuleHidden:\s*true/.test(dmSrc) && /wechatMp/.test(dmSrc), 'wechatMp 标记 capsuleHidden（订阅流程已覆盖，入口不重复）')

console.log('\n=== 结果 ===')
const total = pass + fails.length
if (fails.length === 0) {
  console.log('  [PASS] ' + pass + '/' + total + ' 项全部通过')
  process.exit(0)
} else {
  console.log('  通过 ' + pass + ' / ' + total)
  console.log('  ❌ 失败 ' + fails.length + ' 项：')
  fails.forEach(f => console.log('    · ' + f))
  process.exit(1)
}
