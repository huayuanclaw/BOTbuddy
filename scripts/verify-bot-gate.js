/**
 * 守卫：机器人配置门控（P1-8 G2/G3）
 *
 * 用法：node scripts/verify-bot-gate.js
 *
 * 断言内容
 *  ① 决策表等价性：把 app.json 里**全部注册页**逐一过一遍，
 *     对比「旧硬编码白名单」与「新 slices.requiresBot 单源」两套判定，
 *     只允许 plugins 与花园入口两处差异（方向必须是 需要→不需要，即少一次无谓请求）。
 *  ② settings 必须在两套判定下都为「不需要」（它是绑机器人的地方）。
 *  ③ 非插片路由（分包二级页等）必须默认为「需要」，与旧行为一致。
 *  ④ G3 缓存接线：app.js 有 TTL 常量 / 时间戳字段 / 失效方法，且失败不写缓存。
 *  ⑤ 失效钩子接线：settings / login / profile 三处都在改动机器人或登录态时清时间戳。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')
const slices = require(path.join(MP, 'utils/slices.js'))
const appJson = JSON.parse(fs.readFileSync(path.join(MP, 'app.json'), 'utf8'))

let fail = 0
const ok = (s) => console.log('  ✅ ' + s)
const bad = (s) => { fail++; console.log('  ❌ ' + s) }

/* ── ① 决策表等价性 ── */
// 旧实现（改造前的硬编码白名单，作为回归基准，勿删）
const OLD_NO_BOT_CHECK = ['login/login', 'settings/settings', 'profile/profile', 'envcheck/envcheck', 'community/community']
function oldNeeds(route) {
  const r = String(route || '').replace(/^pages\//, '')
  return OLD_NO_BOT_CHECK.indexOf(r) < 0
}
function newNeeds(route) {
  const sl = slices.getSliceByRoute(route)
  if (!sl) return true
  return sl.requiresBot !== false
}

const routes = []
;(appJson.pages || []).forEach(p => routes.push(p))
;(appJson.subPackages || appJson.subpackages || []).forEach(sp => {
  ;(sp.pages || []).forEach(p => routes.push(sp.root + '/' + p))
})
// 统一成 WXML 里的完整写法 pages/xxx/yyy
const full = routes.map(r => (r.indexOf('pages/') === 0 ? r : 'pages/' + r))

console.log('════ ① 门控决策表等价性（共 ' + full.length + ' 个注册页） ════')
const delta = []
const rows = full.map(r => ({ r, o: oldNeeds(r), n: newNeeds(r) }))
rows.forEach(x => { if (x.o !== x.n) delta.push(x) })

// 2026-10-16：新增「花园游戏」子包（slices 条目 garden_game，requiresBot:false，
// 进插片中心、自带登录不依赖机器人）⇒ 其入口页 subpackages/garden/garden 与 plugins
// 一样走「旧:需要 → 新:不需要」。这是跟随花园子包新增的**预期差异**，不是门控漂移。
// 同日：新增「花园小助手」子包（slices 条目 huahua，requiresBot:false，其 app.js
// 路由豁免逻辑对 subpackages/huahua/ 整包放行，入口页 subpackages/huahua/pages/index/index
// 自带登录不依赖机器人）⇒ 同样走「旧:需要 → 新:不需要」，属预期差异，不是门控漂移。
const EXPECTED_DELTA = ['pages/plugins/plugins', 'pages/subpackages/garden/garden', 'pages/subpackages/huahua/pages/index/index']
const deltaNames = delta.map(d => d.r).sort()
if (deltaNames.join(',') === EXPECTED_DELTA.join(',')) {
  ok('唯一差异 = ' + deltaNames.join(',') + '（旧:需要 → 新:不需要，即省掉一次无谓 mybot/check）')
} else {
  bad('差异集不符合预期：实际 [' + deltaNames.join(',') + ']，期望 [' + EXPECTED_DELTA.join(',') + ']')
}
delta.forEach(d => console.log('     · ' + d.r + '  旧=' + (d.o ? '需要' : '跳过') + ' → 新=' + (d.n ? '需要' : '跳过')))
const needCount = rows.filter(x => x.n).length
console.log('     需要门控 ' + needCount + ' 页 / 跳过 ' + (rows.length - needCount) + ' 页')

/* ── ② settings 双套判定均「不需要」 ── */
console.log('════ ② settings 必须未绑定即可达 ════')
if (oldNeeds('pages/settings/settings') === false && newNeeds('pages/settings/settings') === false) ok('settings 两套判定均为「跳过」，与旧行为一致')
else bad('settings 判定发生漂移')

const slSettings = slices.SLICES.find(s => s.id === 'settings')
if (slSettings && slSettings.requiresBot === false) ok('slices.SLICES.settings.requiresBot === false')
else bad('slices.SLICES.settings.requiresBot 应为 false（实际 ' + (slSettings && slSettings.requiresBot) + '）')
const slPlugins = slices.SLICES.find(s => s.id === 'plugins')
if (slPlugins && slPlugins.requiresBot === false) ok('slices.SLICES.plugins.requiresBot === false（插片中心无需机器人）')
else bad('slices.SLICES.plugins.requiresBot 应为 false')

/* ── ③ 非插片路由默认「需要」 ── */
console.log('════ ③ 非插片路由默认口径 ════')
const nonSlice = full.filter(r => !slices.getSliceByRoute(r))
if (nonSlice.length === 0) console.log('     （本工程所有注册页都能对到插片）')
else {
  const wrong = nonSlice.filter(r => newNeeds(r) !== true)
  if (wrong.length === 0) ok('非插片路由 ' + nonSlice.length + ' 个，全部默认为「需要」（与旧行为一致）')
  else bad('存在非插片路由未默认「需要」：' + wrong.join(', '))
}

/* ── ④ app.js 缓存接线 ── */
console.log('════ ④ G3 缓存接线 ════')
const appJs = fs.readFileSync(path.join(MP, 'app.js'), 'utf8')
const must = [
  ['BOT_CHECK_TTL_MS', 'TTL 常量'],
  ['gd._botCheckedAt = Date.now()', '成功才写时间戳'],
  ['_botCheckCacheFresh(gd)', '缓存命中短路'],
  ['invalidateBotCheck()', '缓存失效方法'],
  ['_botCheckedAt: 0', 'globalData 时间戳字段'],
  ['slices.getSliceByRoute(route)', '单源读插片'],
]
must.forEach(([needle, label]) => {
  if (appJs.indexOf(needle) >= 0) ok(label + ' 存在（' + needle + '）')
  else bad(label + ' 缺失（' + needle + '）')
})
if (appJs.indexOf('_NO_BOT_CHECK_ROUTES') < 0) ok('旧硬编码白名单已移除（无双源残留）')
else bad('app.js 仍存在 _NO_BOT_CHECK_ROUTES，双源未清除')
// 失败分支不得写时间戳：catch 块内应只有 setData，不含 _botCheckedAt
const catchBlock = appJs.slice(appJs.indexOf("api.call('mybot/check')"))
const catchSeg = catchBlock.slice(0, catchBlock.indexOf('.catch(') + 200)
if (catchSeg.indexOf('catch') >= 0 && catchBlock.slice(catchBlock.indexOf('.catch('), catchBlock.indexOf('.catch(') + 160).indexOf('_botCheckedAt') < 0) {
  ok('catch 分支不写缓存时间戳（失败下次重试）')
} else bad('catch 分支疑似写入缓存时间戳，会导致失败结论被缓存')

/* ── ⑤ 失效钩子接线 ── */
console.log('════ ⑤ 失效钩子接线 ════')
const hooks = [
  ['pages/settings/settings.js', '_invalidateBotGate()'],
  ['pages/settings/settings.js', 'invalidateBotCheck'],
  ['pages/login/login.js', '_botCheckedAt = 0'],
  ['pages/profile/profile.js', '_botCheckedAt = 0'],
]
hooks.forEach(([rel, needle]) => {
  const t = fs.readFileSync(path.join(MP, rel), 'utf8')
  if (t.indexOf(needle) >= 0) ok(rel + ' → ' + needle)
  else bad(rel + ' 缺少 ' + needle)
})
const st = fs.readFileSync(path.join(MP, 'pages/settings/settings.js'), 'utf8')
const nDel = (st.match(/_invalidateBotGate\(\)/g) || []).length
if (nDel >= 3) ok('settings 增删机器人两条路径均已接线（_invalidateBotGate 出现 ' + nDel + ' 次，含定义）')
else bad('settings 接线不完整（_invalidateBotGate 出现 ' + nDel + ' 次，应 ≥3）')

console.log('')
console.log(fail === 0 ? '✅ 机器人门控守卫全部通过' : '❌ 机器人门控守卫失败 ' + fail + ' 项')
process.exit(fail === 0 ? 0 : 1)
