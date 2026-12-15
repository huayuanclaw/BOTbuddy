#!/usr/bin/env node
/**
 * 回归守卫：签到页必须同屏显示**三种货币**（积分 / 水滴 / 金币）。
 *
 * ── 背景 ──
 * 2026-10-19 主人反馈：小程序签到页只显示了积分（💎 42），水滴和金币看不到。
 * 实测数据（users 集合，openid 省略）：`{ droplet: 11, droplets: 11, gold: 195, points: 42 }`
 * —— 金币 195 一直存在，只是页面从来没读过它。
 *
 * 根因不是「后端没数据」：`pointsManager.getUserPoints` **本来就一次返回三种**：
 *   currentPoints = users.points
 *   droplets      = users.droplet ?? users.droplets   （后端已做字段兜底）
 *   gold          = users.gold
 * 是前端只取了 `currentPoints`，把另外两个字段丢掉了。
 *
 * 本守卫锁三处：
 *   ① 花园签到页 subpackages/huahua/user/checkin  （用户实际看到的页面）
 *   ② 管理端 pages/admin/checkin/index            （群签到管理页）
 *   ③ 后端 pointsManager / checkinManager 的字段口径
 *
 * ⚠️ 管理端的 `stats.points` 是**本群签到积分**（qq-bot-api 的 _ckGetPoints），
 *    与账户积分 `users.points` 不是同一个口径，WXML 必须分别标注，否则数字对不上会被当 bug 报。
 *
 * 写法约定（项目铁律）：断言按函数体/片段取，不用字符窗口；每条否定断言配自证项。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const P_GARDEN_JS = path.join(ROOT, 'miniprogram/subpackages/huahua/user/checkin/checkin.js')
const P_GARDEN_XML = path.join(ROOT, 'miniprogram/subpackages/huahua/user/checkin/checkin.wxml')
const P_GARDEN_CSS = path.join(ROOT, 'miniprogram/subpackages/huahua/user/checkin/checkin.wxss')
const P_ADMIN_JS = path.join(ROOT, 'miniprogram/pages/admin/checkin/index/index.js')
const P_ADMIN_XML = path.join(ROOT, 'miniprogram/pages/admin/checkin/index/index.wxml')
const P_ADMIN_CSS = path.join(ROOT, 'miniprogram/pages/admin/checkin/index/index.wxss')
const P_POINTS = path.join(ROOT, 'cloudfunctions/gardenApi/_src/pointsManager/index.js')

let failed = 0
let passed = 0
function ok(name, cond, detail) {
  if (cond) { passed++; console.log('  ✅ ' + name) }
  else { failed++; console.log('  ❌ ' + name + (detail ? '\n       → ' + detail : '')) }
}

function read(p, label) {
  try { return fs.readFileSync(p, 'utf8') }
  catch (e) { ok('（自证）读取 ' + label, false, p + ' 不存在'); return '' }
}

// 取函数体（花括号配对；跳过字符串/模板/正则里的花括号不精确但本项目够用）
function bodyOf(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(', 'g')
  const m = re.exec(src)
  if (!m) return ''
  let i = m.index + m[0].length
  while (i < src.length && src[i] !== '{') i++
  const start = i
  let depth = 0
  while (i < src.length) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue }
        if (src[i] === q) { i++; break }
        i++
      }
      continue
    }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) { i++; break } }
    i++
  }
  return src.slice(start, i)
}

// 方法简写（`async loadWallet() {` / `loadStats() {`）：从名字往后取到配对右花括号
function methodOf(src, name) {
  const re = new RegExp('(?:async\\s+)?' + name + '\\s*\\([^)]*\\)\\s*\\{', 'g')
  const m = re.exec(src)
  if (!m) return ''
  let i = m.index + m[0].length - 1     // 指向 '{'
  const start = i
  let depth = 0
  while (i < src.length) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue }
        if (src[i] === q) { i++; break }
        i++
      }
      continue
    }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) { i++; break } }
    i++
  }
  return src.slice(start, i)
}

console.log('守卫：签到页同屏显示 积分 / 水滴 / 金币\n')

// ══════════════════════════════════════════════════
// 1. 后端：getUserPoints 必须真的返回三种货币
// ══════════════════════════════════════════════════
console.log('── 1. 后端 getUserPoints 字段口径 ──')
const pointsSrc = read(P_POINTS, 'pointsManager/index.js')
const gi = pointsSrc.indexOf("case 'getUserPoints'")
const gf = pointsSrc.indexOf("case 'getConfig'")
const guBlock = (gi >= 0 && gf > gi) ? pointsSrc.slice(gi, gf) : ''
ok('（自证）取到 getUserPoints 分支', guBlock.length > 500,
  guBlock ? '只取到 ' + guBlock.length + ' 字符' : '未取到 → 后面的字段断言全部失效')
ok('后端从 users.points 取积分', /user\.points/.test(guBlock), '积分来源不是 users.points')
ok('后端对水滴做 droplet ?? droplets 字段兜底',
  /user\.droplet\s*\?\?\s*user\.droplets/.test(guBlock),
  '没有字段兜底 → 历史数据只写 droplets 的用户水滴会显示 0（已实测存在 droplet=12 / droplets=95 的漂移记录）')
ok('后端读取 users.gold', /user\.gold/.test(guBlock), '金币来源缺失')
ok('返回体里三种货币都带出去（droplets / gold）',
  /droplets\s*,/.test(guBlock) && /gold\s*\n?\s*}/.test(guBlock) || (/droplets/.test(guBlock) && /gold/.test(guBlock)),
  '返回体缺 droplets 或 gold → 前端拿不到')

// ══════════════════════════════════════════════════
// 2. 花园签到页（用户实际看到的）
// ══════════════════════════════════════════════════
console.log('\n── 2. 花园签到页 ──')
const gJs = read(P_GARDEN_JS, 'checkin.js')
const gXml = read(P_GARDEN_XML, 'checkin.wxml')
const gCss = read(P_GARDEN_CSS, 'checkin.wxss')

ok('data 里有 userDroplets', /userDroplets\s*:\s*0/.test(gJs), '初始值缺失 → wxml 渲染 undefined')
ok('data 里有 userGold', /userGold\s*:\s*0/.test(gJs), '初始值缺失 → wxml 渲染 undefined')

const loadStats = methodOf(gJs, 'loadStats')
ok('（自证）取到 loadStats 方法体', loadStats.length > 200,
  loadStats ? '只取到 ' + loadStats.length + ' 字符' : '未取到')
ok('loadStats 里写 userDroplets', /userDroplets\s*:/.test(loadStats), '水滴没有写进 data')
ok('loadStats 里写 userGold', /userGold\s*:/.test(loadStats), '金币没有写进 data')
ok('loadStats 从 wallet.droplets 取值', /wallet\.droplets|data\.droplets|result\.data\.droplets/.test(loadStats),
  '取值路径变了 → 可能取到 undefined')
ok('loadStats 从 wallet.gold 取值', /wallet\.gold|data\.gold|result\.data\.gold/.test(loadStats),
  '取值路径变了 → 可能取到 undefined')

// WXML 三个都渲染
ok('wxml 渲染 userPoints', gXml.indexOf('{{userPoints}}') >= 0)
ok('wxml 渲染 userDroplets', gXml.indexOf('{{userDroplets}}') >= 0, '水滴没渲染 → 用户还是看不到')
ok('wxml 渲染 userGold', gXml.indexOf('{{userGold}}') >= 0, '金币没渲染 → 用户还是看不到')
ok('wxml 三个货币标签文字都在（积分 / 水滴 / 金币）',
  gXml.indexOf('>积分<') >= 0 && gXml.indexOf('>水滴<') >= 0 && gXml.indexOf('>金币<') >= 0,
  '有数值没标签 → 用户不知道哪个是哪个')
ok('wxml 用 wallet-row 容器', gXml.indexOf('class="wallet-row"') >= 0)

// WXSS 类必须真的定义（wxml 里有 class 但 wxss 没定义 = 样式全丢）
const NEED_CSS = ['wallet-row', 'wallet-item', 'wallet-icon', 'wallet-value', 'wallet-label']
const missingCss = NEED_CSS.filter(c => !new RegExp('\\.' + c + '[\\s,{]').test(gCss))
ok('wxss 定义了全部 wallet-* 类', missingCss.length === 0,
  '缺：' + missingCss.join(', ') + ' → 页面会变成裸文字')

// 自证：wallet-* 类没有重复定义（重复则后写胜出，可能互相覆盖）
const dupCss = NEED_CSS.filter(c => (gCss.match(new RegExp('^\\.' + c + '[\\s,{]', 'gm')) || []).length > 1)
ok('（自证）wallet-* 无重复定义', dupCss.length === 0, '重复定义：' + dupCss.join(', '))

// ══════════════════════════════════════════════════
// 3. 管理端签到页
// ══════════════════════════════════════════════════
console.log('\n── 3. 管理端签到页 ──')
const aJs = read(P_ADMIN_JS, 'admin/checkin/index.js')
const aXml = read(P_ADMIN_XML, 'admin/checkin/index.wxml')
const aCss = read(P_ADMIN_CSS, 'admin/checkin/index.wxss')

ok('data 里有 wallet 对象（points / droplets / gold 三项齐全）',
  /wallet\s*:\s*\{[^}]*points[^}]*droplets[^}]*gold/.test(aJs),
  'wallet 结构不完整')

const loadWallet = methodOf(aJs, 'loadWallet')
ok('（自证）取到 loadWallet 方法体', loadWallet.length > 150,
  loadWallet ? '只取到 ' + loadWallet.length + ' 字符' : '未取到 → 管理端资产永远显示 0')
ok('loadWallet 调的是 pointsManager', /name:\s*'pointsManager'/.test(loadWallet),
  '数据源不是 pointsManager → 口径会和花园页不一致')
ok('loadWallet 取 currentPoints / droplets / gold 三个字段',
  /currentPoints/.test(loadWallet) && /droplets/.test(loadWallet) && /gold/.test(loadWallet),
  '少取字段 → 对应货币恒为 0')
ok('loadWallet 被 loadAll 调用', /this\.loadWallet\(\)/.test(aJs),
  '方法定义了但没人调 → 死代码（「方法定义了 ≠ 可用」）')

ok('admin wxml 渲染 wallet.points', aXml.indexOf('{{wallet.points}}') >= 0)
ok('admin wxml 渲染 wallet.droplets', aXml.indexOf('{{wallet.droplets}}') >= 0)
ok('admin wxml 渲染 wallet.gold', aXml.indexOf('{{wallet.gold}}') >= 0)
ok('admin wxml 把群积分与账户积分区分标注（「群积分」字样）',
  aXml.indexOf('群积分') >= 0,
  '两个「积分」同屏不标注 → 用户会当成同一个数字对不上来报 bug')

const aMissing = NEED_CSS.filter(c => !new RegExp('\\.' + c + '[\\s,{]').test(aCss))
ok('admin wxss 定义了全部 wallet-* 类', aMissing.length === 0,
  '缺：' + aMissing.join(', '))

// ══════════════════════════════════════════════════
// 4. 行为级：模拟后端返回，验证前端不会把 0 吃掉
// ══════════════════════════════════════════════════
console.log('\n── 4. 行为级：字段映射（vm 真跑）──')
const vm = require('vm')
const pickSrc = (function () {
  // 从 loadWallet 里抽出实际生效的映射表达式，避免守卫断言与实际运行脱节
  const m = /const\s+n\s*=\s*\(v\)\s*=>\s*\{[^}]*\}/.exec(loadWallet)
  return m ? m[0] : ''
})()
ok('（自证）抽到 loadWallet 里的数值兜底函数', !!pickSrc, '抽取失败 → 下面两项无意义')
if (pickSrc) {
  const sb = {}
  vm.runInNewContext(pickSrc + '\n__r = [n(0), n("0"), n(null), n(undefined), n("abc"), n(195)];', sb)
  const r = sb.__r
  ok('数值兜底：0 / "0" / null / undefined / NaN 都归零，正常数字保留',
    r[0] === 0 && r[1] === 0 && r[2] === 0 && r[3] === 0 && r[4] === 0 && r[5] === 195,
    '实际：' + JSON.stringify(r))
}

// ═══ 汇总 ═══
console.log('\n' + '─'.repeat(70))
if (failed) {
  console.log('❌ 失败 ' + failed + ' 项 / 共 ' + (passed + failed) + ' 项')
  process.exit(1)
}
console.log('✅ 全部通过（通过 ' + passed + ' / 共 ' + passed + '）')
