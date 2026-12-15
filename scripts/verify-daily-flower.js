/**
 * 守卫：每日早报「花卉三模块」契约
 *   🌸 花语花识（花卉知识）· 🌷 每日一花（每天一种、不重复）· 🌿 养护知识（养花养护内容）
 * ─────────────────────────────────────────────────────────────
 * 需求来源（2026-10-06 用户）：`<daily 页>` 增加养花养护内容、和花卉知识，增加每日一花，
 *   每天介绍一种花卉，**不能重复**。同批反馈的截图里「养护知识」的图标显示成一个空方框。
 *
 * 这个「不能重复」看着简单，但坑在三个地方，任何一处踩了都只能靠**肉眼发现**：
 *
 *   ① **哈希随机 ≠ 轮转**。本项目其它词库模块都用 `_hashMod(seedBase + 'x', N)` 取值 ——
 *      那是「随机取一」，在 N 天里必然碰撞（生日悖论：池子 60 条时约 40 天就会出现重复），
 *      撑不起「每天不重复」这个承诺。必须改成「洗好一副牌、按天发牌」的全池轮转。
 *      ⇒ C 组直接**真跑**一个完整周期，断言零重复。
 *
 *   ② **必须是纯日期函数**。早报/午报/晚报同一天三个时段若取到不同的花，
 *      用户会认为「重复推送 / 内容乱跳」。⇒ C7 断言同一日内任意时刻日序相同。
 *
 *   ③ **洗牌必须确定性**。一旦用了 `Math.random()`，小程序「预览」与云端「到点发送」、
 *      以及不同云函数实例之间就会各洗各的牌 ⇒ 预览骗人（本项目铁律：预览必须等于实发）。
 *      ⇒ C10 断言源码里不出现 Math.random，并**在新沙箱里重跑**比对结果。
 *
 * 另外两条真实踩过的坑，一并固化成回归断言：
 *
 *   ④ **三处注册漏一处 = 静默失效**。前端 `data/daily-modules.js` 有、云端
 *      `TASK_SRC_MODULES` 没有 ⇒ `_normTaskSource` 把模块**静默过滤掉**：前端勾了、
 *      到点却没内容，全程不报任何错。⇒ A 组把「模块定义 ↔ 云端白名单 ↔ 取值分支 ↔
 *      正文渲染 ↔ 前端渲染分支」五处一起锁死，并额外断言「前端定义的每个模块键都在
 *      云端白名单里」（这条不只防 dailyflower，是防这一类）。
 *
 *   ⑤ **新版 emoji 在真机上是空方框**。「养护知识」原来用的 🪴 是 Emoji 13.0（2020 新增），
 *      老系统的 emoji 字体没有这个字形 ⇒ 渲染成 tofu（用户截图实测）。
 *      ⇒ B 组用一份「新增 emoji 黑名单」扫全部模块图标。
 *
 * 分组：
 *   A 三处注册齐全（含「前端模块键 ⊆ 云端白名单」的通用断言）
 *   B 图标可渲染（新增 emoji 黑名单 + 两端标签同口径）
 *   C 不重复契约（vm 真跑一个完整周期 + 同日稳定性 + 确定性 + 错开一位）
 *   D 两端渲染同口径（**同一份假花数据**分别真跑云端 sections 与前端 _moduleLines，逐行 ===）
 *
 * 运行：node scripts/verify-daily-flower.js   （退出码 0 = 全通过）
 *
 * ── 变异测试记录（2026-10-06，改坏 → 守卫必须变红 → 还原 → 必须变绿；16/16 符合预期）──
 * 这不是形式：本次就用它抓出了自己 4 条**假绿**断言，逐条补强后才达标。改这个守卫时请重跑一遍。
 *   ① `flower` 的 offset 1→0（两模块同日撞车）           → 初版漏！函数对但**接线**没测 ⇒ 新增 C5/C6
 *   ② `dailyflower` 轮转→`_hashMod`（需求没被满足）      → C2 / C12
 *   ③ 洗牌种子改 `Math.random`（预览≠到点发送）          → C1 / C18
 *   ④ 日序时间单位「天」→「小时」                        → 初版漏！`Math.floor` 会吃掉 <1 天的偏移，
 *                                                          只断言「同日相等」抓不到 ⇒ 新增 C16/C17
 *   ⑤ 取模写成 `Math.abs`（负日序与正日序重叠）          → 初版漏！只扫 [0,N) 抓不到 ⇒ 新增 C21
 *   ⑥ 抽掉云端 `TASK_SRC_MODULES` 里的 dailyflower       → A5 / A6
 *   ⑦⑧ 删云端取值分支 / 删云端正文渲染                   → A8 / A10
 *   ⑨⑩ 删前端模块定义 / 删前端渲染分支                   → A2 / A12
 *   ⑪ 养护知识图标改回 🪴（真机空方框）                  → B1 / B2
 *   ⑫ 云端段标签与前端 label 不同口径                    → 初版漏！只 `indexOf(文案)` ⇒ 改图标抓不到
 *                                                          ⇒ 改成「图标+空格+文案」**逐字相等**
 *   ⑬⑭⑮ 前端删行 / 前端改文案 / 云端退回旧版行数        → D2 / D5
 *   ⑯ 花卉池少一条                                       → **期望仍绿**（池长是范围断言，不是硬编码数字）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const API = P('cloudfunctions', 'qq-bot-api', 'index.js')
const MODS = P('miniprogram', 'data', 'daily-modules.js')
const PAGE = P('miniprogram', 'pages', 'subscribe', 'daily', 'index.js')

const read = (p) => { const s = fs.readFileSync(p, 'utf8'); if (!s.trim()) throw new Error('空文件：' + p); return s }
// 🚨 qq-bot-api 的 index.js 是 **CRLF**：不先归一化，所有跨行正则都匹配不上 ⇒ 一片假红（已踩过）
const apiCode = read(API).replace(/\r\n/g, '\n')
const modCode = read(MODS).replace(/\r\n/g, '\n')
const pageCode = read(PAGE).replace(/\r\n/g, '\n')

let pass = 0, fail = 0
function check (label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}
function section (t) { console.log('\n' + t) }

/* ── 工具：剥注释 ──────────────────────────────────────────────
 * 🚨 必须剥：本项目注释里习惯写「反例」和「需求原文」，不剥的话注释里的字符串会把
 *    断言顶红/顶绿（已 3 次假红）。字符串与模板字面量整体保留（断言要读它们的内容）。
 * ────────────────────────────────────────────────────────────── */
function stripComments (src) {
  let out = ''
  let i = 0
  const n = src.length
  let q = ''
  while (i < n) {
    const c = src[i]
    const d = src[i + 1]
    if (q) {
      out += c
      if (c === '\\') { out += (d || ''); i += 2; continue }
      if (c === q) q = ''
      i++
      continue
    }
    if (c === "'" || c === '"' || c === '`') { q = c; out += c; i++; continue }
    // 正则字面量里的转义（如 /^https?:\/\//i）：把 `\` 与后一字符整体跳过
    if (c === '\\' && d) { out += c + d; i += 2; continue }
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue }
    if (c === '/' && d === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue }
    out += c
    i++
  }
  return out
}
const apiC = stripComments(apiCode)
const modC = stripComments(modCode)
const pageC = stripComments(pageCode)

/* 从源码里抠出一个顶层函数（到行首 } 为止）。找不返回 null —— 调用方必须先断言非空。 */
function extractFn (src, name) {
  const re = new RegExp('(?:^|\\n)(?:async\\s+)?function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return null
  const start = m.index + (m[0].startsWith('\n') ? 1 : 0)
  const close = src.indexOf('\n}', start)
  if (close < 0) return null
  return src.slice(start, close + 2)
}
/* 抠出 `const NAME = [ … ]` / `const NAME = { … }`（到行首 `]` / `}` 为止） */
function extractDecl (src, name) {
  const at = src.indexOf('const ' + name + ' = ')
  if (at < 0) return null
  const closeB = src.indexOf('\n]', at)
  const closeC = src.indexOf('\n}', at)
  let close
  if (closeB < 0) close = closeC
  else if (closeC < 0) close = closeB
  else close = Math.min(closeB, closeC)
  if (close < 0) return null
  return src.slice(at, close + 2)
}

/* ── 假数据：同时喂给云端 sections 与前端 _moduleLines，逐行比对 ── */
const FAKE = {
  name: '龙胆', alias: '胆草', family: '龙胆科 · 龙胆属', bloom: '9-11月',
  light: '全日照', water: '见干见湿，忌闷湿', meaning: '喜欢看忧伤时的你',
  care: '喜冷凉，用排水好的酸性土', tip: '龙胆是典型的高山花卉，低海拔栽培最难的是过夏'
}
const NO_ALIAS = Object.assign({}, FAKE, { alias: '' })   // 走 alias 的空分支（两端都必须同样处理）

/* ════════════════════════════════════════════════════
 * A. 三处注册齐全（漏一处 = 静默失效）
 * ════════════════════════════════════════════════════ */
section('A. 模块注册三处齐全')

const dailyModsObj = (() => {
  const m = /const DAILY_MODULES = \{[\s\S]*?\n\}/.exec(modC)
  return m ? m[0] : null
})()
check('A0 提取自证：拿到前端 DAILY_MODULES 对象字面量', !!dailyModsObj && dailyModsObj.length > 200,
  'len=' + (dailyModsObj ? dailyModsObj.length : 'null'))

// 前端定义的「模块键 → 图标 / 分类」
const modKeys = []
const modIcons = {}
const modLabels = {}
if (dailyModsObj) {
  const re = /^\s{2}([A-Za-z][A-Za-z0-9_]*):\s*\{([^}]*)\}/gm
  let m
  while ((m = re.exec(dailyModsObj))) {
    modKeys.push(m[1])
    const ic = /icon:\s*'([^']*)'/.exec(m[2])
    const lb = /label:\s*'([^']*)'/.exec(m[2])
    const ct = /category:\s*'([^']*)'/.exec(m[2])
    modIcons[m[1]] = ic ? ic[1] : ''
    modLabels[m[1]] = { label: lb ? lb[1] : '', category: ct ? ct[1] : '' }
  }
}
check('A1 前端 DAILY_MODULES 解析出模块（≥ 20）', modKeys.length >= 20, 'n=' + modKeys.length)

const FLOWER_KEYS = ['flower', 'dailyflower', 'plantcare']
check('A2 前端已注册 dailyflower（category = 花卉）',
  !!modLabels.dailyflower && modLabels.dailyflower.category === '花卉',
  JSON.stringify(modLabels.dailyflower || null))
check('A3 前端「花卉」分组恰好是 花语花识 / 每日一花 / 养护知识 三个',
  modKeys.filter(k => modLabels[k].category === '花卉').sort().join(',') === FLOWER_KEYS.slice().sort().join(','),
  '实际=' + modKeys.filter(k => modLabels[k].category === '花卉').join(','))

const srcModulesBlock = (() => {
  const m = /const TASK_SRC_MODULES = \[[\s\S]*?\]/.exec(apiC)
  return m ? m[0] : null
})()
check('A4 提取自证：拿到云端 TASK_SRC_MODULES 白名单', !!srcModulesBlock && srcModulesBlock.length > 200,
  'len=' + (srcModulesBlock ? srcModulesBlock.length : 'null'))

const cloudWhitelist = (() => {
  if (!srcModulesBlock) return []
  return (srcModulesBlock.match(/'([a-zA-Z][a-zA-Z0-9_]*)'/g) || []).map(s => s.replace(/'/g, ''))
})()
check('A5 云端 TASK_SRC_MODULES 已含 dailyflower', cloudWhitelist.indexOf('dailyflower') >= 0,
  '缺失 ⇒ 前端勾了会被 _normTaskSource 静默过滤，到点无内容且不报错')

// 🎯 通用断言：前端定义的**每一个**模块键都必须在云端白名单里。
//    这条不只防 dailyflower —— 它防的是「新增模块忘了同步白名单」这**一整类**静默失效。
const missingInCloud = modKeys.filter(k => cloudWhitelist.indexOf(k) < 0)
check('A6 前端模块键 ⊆ 云端 TASK_SRC_MODULES（防「新增模块漏白名单」）',
  missingInCloud.length === 0, '云端缺：' + missingInCloud.join(', '))

const dailyModulesFn = extractFn(apiC, '_dailyModules')
check('A7 提取自证：拿到云端 _dailyModules 函数体', !!dailyModulesFn && dailyModulesFn.length > 1000,
  'len=' + (dailyModulesFn ? dailyModulesFn.length : 'null'))
check('A8 云端 _dailyModules 有 dailyflower 取值分支',
  !!dailyModulesFn && /want\.has\('dailyflower'\)/.test(dailyModulesFn))

const dailyBuildFn = extractFn(apiC, '_dailyBuild')
check('A9 提取自证：拿到云端 _dailyBuild 函数体', !!dailyBuildFn && dailyBuildFn.length > 500,
  'len=' + (dailyBuildFn ? dailyBuildFn.length : 'null'))
check('A10 云端 _dailyBuild 正文渲染含「🌷 每日一花」段',
  !!dailyBuildFn && dailyBuildFn.indexOf('每日一花') >= 0)

const moduleLinesMethod = (() => {
  const m = /  _moduleLines\(key, v\) \{[\s\S]*?\n  \},/.exec(pageC)
  return m ? m[0] : null
})()
check('A11 提取自证：拿到前端 _moduleLines 方法体', !!moduleLinesMethod && moduleLinesMethod.length > 800,
  'len=' + (moduleLinesMethod ? moduleLinesMethod.length : 'null'))
check('A12 前端 _moduleLines 有 dailyflower 分支',
  !!moduleLinesMethod && /case 'dailyflower'/.test(moduleLinesMethod))

check('A13 云端「每日一花」不出现在「依赖群上下文」模块名单里（否则私聊/频道目标会被误剔除）',
  !/const DAILY_GROUP_MODULES = \[[^\]]*dailyflower/.test(apiC))

/* 云端某个模块的**段标签**（`sections.push({ label: '…' })`）—— 用于与前端 label 逐字比对。
 * 🚨 在**已剥注释**的 apiC 上跑：否则注释里的同名标签会让断言假绿。
 * 🚨 比对必须**逐字相等**（`图标 + 空格 + 文案`），不能只 `indexOf(文案)` ——
 *    那样把云端的 🌿 换成任何别的图标都抓不到（实测变异 #11 就这么漏过去的）。 */
function cloudLabelOf (key) {
  const re = new RegExp("if \\(data\\." + key + "\\)\\s*\\{?[\\s\\S]{0,200}?sections\\.push\\(\\{ label: '([^']*)'")
  const m = re.exec(apiC)
  return m ? m[1] : ''
}
const expectLabel = (k) => (modIcons[k] || '') + ' ' + ((modLabels[k] || {}).label || '')

/* ════════════════════════════════════════════════════
 * B. 图标可渲染（新增 emoji 在真机上是空方框）
 * ════════════════════════════════════════════════════ */
section('B. 图标可渲染性')

// Emoji 13.0（2020-09）及之后新增的字符：老系统字体无字形 ⇒ 真机渲染成 tofu（空方框）。
// 用户 2026-10-06 的截图实测：🪴 显示成一个空方框。
const NEW_EMOJI = [
  '🪴', '🪷', '🪻', '🪼', '🪸', '🪹', '🪺', '🪨', '🪵', '🪄', '🪅', '🪆', '🪐', '🪑', '🪒', '🪓',
  '🪔', '🪕', '🪖', '🪗', '🪘', '🪙', '🪚', '🪛', '🪜', '🪝', '🪞', '🪟', '🪠', '🪡', '🪢', '🪣',
  '🫀', '🫁', '🫂', '🫃', '🫄', '🫅', '🫐', '🫑', '🫒', '🫓', '🫔', '🫕', '🫖', '🫗', '🫘', '🫙',
  '🫚', '🫛', '🫠', '🫡', '🫢', '🫣', '🫤', '🫥', '🫦', '🫧', '🫨', '🫰', '🫱', '🫲', '🫳', '🫴',
  '🫵', '🫶', '🫷', '🫸', '🩷', '🩵', '🩶', '🩸', '🩹', '🩺', '🩻', '🩼', '🪭', '🪮', '🪯', '🪰',
  '🪱', '🪲', '🪳', '🪶', '🪿', '🫎', '🫏', '🛜', '🧌', '🪇', '🪈'
]
const badIcons = modKeys.filter(k => NEW_EMOJI.indexOf(modIcons[k]) >= 0)
check('B1 全部模块图标都不是「老系统无字形」的新版 emoji',
  badIcons.length === 0,
  badIcons.map(k => k + '=' + modIcons[k]).join(', ') + '（真机会显示成空方框）')
check('B2 回归：🪴 已从「养护知识」图标位移除（本次用户截图报的正是它）',
  modIcons.plantcare !== '🪴', '当前=' + modIcons.plantcare)
check('B3 花卉组三个模块图标均已定义且非空',
  FLOWER_KEYS.every(k => !!modIcons[k]), JSON.stringify(FLOWER_KEYS.map(k => k + '=' + modIcons[k])))

/* ════════════════════════════════════════════════════
 * C. 「不重复」契约（vm 真跑一个完整周期）
 * ════════════════════════════════════════════════════ */
section('C. 「每日一花不重复」契约（vm 真跑）')

/* 🚨 池子已外置到 `data/*.json`（2026-10-06：一年 365 天不重复 ⇒ 池要 ≥366 条，
 *    1.3MB 的 index.js 塞不下也改不动）。守卫必须读**真实数据源**，而不是从源码里抠 ——
 *    并且要额外断言 index.js **确实 require 了它**：否则数据改了、线上不生效 ⇒ 假绿。 */
const POOL_DIR = path.join(ROOT, 'cloudfunctions', 'qq-bot-api', 'data')
function readPoolJson (file) {
  try { return JSON.parse(fs.readFileSync(path.join(POOL_DIR, file), 'utf8')) } catch (e) { return null }
}
const flowerPoolRaw = readPoolJson('flower-pool.json')
const plantcarePoolRaw = readPoolJson('plantcare-pool.json')
const flowerPoolItems = (flowerPoolRaw && flowerPoolRaw.items) || []
const plantcareItems = (plantcarePoolRaw && plantcarePoolRaw.items) || []

// 一年按闰年算：池子少一条，第 367 天必然重复
const MIN_POOL = 366

section('C-pre. 内容池外置接线（数据来源与 require 路径）')
check('C00 data/flower-pool.json 与 data/plantcare-pool.json 存在且可解析',
  !!(flowerPoolRaw && plantcarePoolRaw))
check('C01 JSON 自带 count 与 items.length 一致（防手工改坏）',
  flowerPoolRaw && flowerPoolRaw.count === flowerPoolItems.length &&
  plantcarePoolRaw && plantcarePoolRaw.count === plantcareItems.length,
  'flower=' + (flowerPoolRaw && flowerPoolRaw.count) + '/' + flowerPoolItems.length +
  ' care=' + (plantcarePoolRaw && plantcarePoolRaw.count) + '/' + plantcareItems.length)
check('C02 ★index.js 确实 require 了两个池的 JSON（改数据不改接线 ⇒ 线上不生效）',
  /_loadJsonPool\('\.\/data\/flower-pool\.json'/.test(apiC) &&
  /_loadJsonPool\('\.\/data\/plantcare-pool\.json'/.test(apiC))
check('C03 _loadJsonPool 载入失败时回落空数组而不是抛错（空池只是没内容，崩了是整台不可用）',
  /console\.error\('\[pool\] load fail'/.test(apiC) && /return \[\]/.test(extractFn(apiC, '_loadJsonPool') || ''))
check('C04 ★花卉池 ≥ ' + MIN_POOL + ' 条（闰年 366 天每天不重复）',
  flowerPoolItems.length >= MIN_POOL, 'n=' + flowerPoolItems.length)
check('C05 ★养护池 ≥ ' + MIN_POOL + ' 条（闰年 366 天每天不重复）',
  plantcareItems.length >= MIN_POOL, 'n=' + plantcareItems.length)

const declFlowers = 'const _FLOWERS = ' + JSON.stringify(flowerPoolItems)
const declPlantcare = 'const _PLANTCARE = ' + JSON.stringify(plantcareItems)
const fnDayIndex = extractFn(apiC, '_bjDayIndex')
const fnShuffle = extractFn(apiC, '_rotShuffle')
const fnPick = extractFn(apiC, '_rotPick')
check('C0 提取自证：花卉池 / 养护池 / 轮转三函数均已抽取',
  !!(declFlowers && declPlantcare && fnDayIndex && fnShuffle && fnPick),
  [declFlowers && 'FLOWERS', declPlantcare && 'PLANTCARE', fnDayIndex && '_bjDayIndex',
    fnShuffle && '_rotShuffle', fnPick && '_rotPick'].filter(Boolean).join(','))

// 🚨 洗牌绝不能依赖 Math.random：否则「预览」与「到点发送」、不同函数实例各洗各的牌 ⇒ 预览骗人
check('C1 洗牌是确定性的（源码里没有 Math.random / Date.now 参与洗牌）',
  !!fnShuffle && fnShuffle.indexOf('Math.random') < 0 && fnShuffle.indexOf('Date.now') < 0)
check('C2 取值走「池 + 日序」而不是哈希随机（源码里没有 _hashMod 参与花卉三模块）',
  !!dailyModulesFn && !/_FLOWERS\[_hashMod|_PLANTCARE\[_hashMod/.test(dailyModulesFn))

function loadRotation () {
  const src = [declFlowers, declPlantcare, fnDayIndex, 'const _ROT_EPOCH_MS = 0',
    fnShuffle, 'const _ROT_DECKS = new Map()', fnPick,
    'module.exports = { _FLOWERS, _PLANTCARE, _bjDayIndex, _rotShuffle, _rotPick }'].join('\n')
  const m = { exports: {} }
  vm.runInNewContext(src, { module: m, exports: m.exports, Date, Math, Map, Number, Array, Object, JSON, console })
  return m.exports
}
let rot = null
try { rot = loadRotation() } catch (e) { check('C3 轮转代码可在沙箱中求值', false, String(e && e.message)) }
if (rot) {
  const { _FLOWERS, _PLANTCARE, _rotPick, _rotShuffle, _bjDayIndex } = rot
  const N = _FLOWERS.length

  /* 🎯 接线断言（不是「函数支持 offset」，而是「调用点确实这么传」）——
   * 只测函数不测接线是典型假绿：把调用点的 offset 从 1 改成 0，函数本身毫无变化，
   * 「两模块同日撞车」这种用户可见的重复照样发生，而只测函数的守卫全绿。
   * ⚠️ offset 可以写成具名常量（如 FLOWER_SIDE_OFFSET）⇒ 要能把它**求值**成数字再断言，
   *    否则一改可读性就假红。 */
  const resolveNum = (tok) => {
    if (/^-?\d+$/.test(tok)) return Number(tok)
    const m = new RegExp('const\\s+' + tok + '\\s*=\\s*([^\\n]+)').exec(apiC)
    if (!m) return NaN
    try {
      return vm.runInNewContext('(' + m[1].replace(/\/\/.*$/, '') + ')',
        { _FLOWERS: _FLOWERS, _PLANTCARE: _PLANTCARE, Math: Math })
    } catch (e) { return NaN }
  }
  const WIRE = {}
  for (const k of ['dailyflower', 'flower', 'plantcare']) {
    const re = new RegExp("\\.has\\('" + k + "'\\)\\) out\\." + k
      + " = _rotPick\\((_FLOWERS|_PLANTCARE), _dayIdx, ([A-Za-z_][A-Za-z0-9_]*|-?\\d+)\\)")
    const w = re.exec(dailyModulesFn || '')
    WIRE[k] = w ? { pool: w[1], offTok: w[2], off: resolveNum(w[2]) } : null
  }
  check('C3 三处调用点都真的走「池 + 日序」而不是别的取数方式',
    !!(WIRE.dailyflower && WIRE.flower && WIRE.plantcare), JSON.stringify(WIRE))
  check('C4 调用点用的池正确（花语花识/每日一花 → 花卉池，养护知识 → 养护池）',
    !!WIRE.dailyflower && WIRE.dailyflower.pool === '_FLOWERS' &&
    !!WIRE.flower && WIRE.flower.pool === '_FLOWERS' &&
    !!WIRE.plantcare && WIRE.plantcare.pool === '_PLANTCARE', JSON.stringify(WIRE))
  check('C4b 调用点的 offset 都能求出数值（具名常量也必须可求值）',
    !!(WIRE.dailyflower && isFinite(WIRE.dailyflower.off)) &&
    !!(WIRE.flower && isFinite(WIRE.flower.off)) &&
    !!(WIRE.plantcare && isFinite(WIRE.plantcare.off)),
    JSON.stringify({ d: (WIRE.dailyflower || {}).off, f: (WIRE.flower || {}).off, p: (WIRE.plantcare || {}).off }))
  check('C5 ★接线：两个花卉模块的日序 offset 确实错开（同时勾选不会介绍同一朵花）',
    !!WIRE.dailyflower && !!WIRE.flower && WIRE.dailyflower.off !== WIRE.flower.off,
    'dailyflower.off=' + (WIRE.dailyflower || {}).off + ' flower.off=' + (WIRE.flower || {}).off)
  if (WIRE.dailyflower && WIRE.flower && isFinite(WIRE.dailyflower.off) && isFinite(WIRE.flower.off)) {
    let wireCollide = 0
    for (let d = 0; d < N; d++) {
      const a = _rotPick(_FLOWERS, d, WIRE.dailyflower.off).name
      const b = _rotPick(_FLOWERS, d, WIRE.flower.off).name
      if (a === b) wireCollide++
    }
    check('C6 按**真实调用点**的 offset 真跑一个周期，两模块零撞车', wireCollide === 0,
      '撞车 ' + wireCollide + ' 天')
    // 🎯 光「不同日」不够：错开 1 位时「明天的每日一花」今天就会在花语花识里露脸，
    //    用户第二天看到同一朵花，会当成重复 ⇒ 要求两个模块的取值至少相隔 7 天。
    const gap0 = Math.abs(WIRE.flower.off - WIRE.dailyflower.off) % N
    const gap = Math.min(gap0, N - gap0)
    check('C6b ★两模块的取值至少相隔 7 天（错开一位那种「明天的主角今天就露脸」不算合格）',
      gap >= 7, '实测相隔 ' + gap + ' 天（池 ' + N + '）')
  }

  /* ★ 与 C04 同口径：C04 看 JSON 文件，C7 看沙箱里真实参与轮转的那份池。
     两边都卡 ≥366，防止「文件够大但接线读的是另一份小池」。 */
  check('C7 花卉池规模 ≥ ' + MIN_POOL + ' 种（闰年 366 天每天不重复）', N >= MIN_POOL, 'N=' + N)
  check('C8 养护池规模 ≥ ' + MIN_POOL + ' 条（闰年 366 天每天不重复）',
    _PLANTCARE.length >= MIN_POOL, 'n=' + _PLANTCARE.length)

  const needFields = ['name', 'family', 'bloom', 'light', 'water', 'meaning', 'care', 'tip']
  const lackField = _FLOWERS.filter(f => needFields.some(k => !f[k]))
  check('C9 每种花 8 个字段齐全（缺字段会让云端渲染出 `💡 undefined`）',
    lackField.length === 0, lackField.map(f => f.name).join(', '))
  check('C10 花名唯一（重复花名 = 用户看到「同一朵花又来一次」）',
    new Set(_FLOWERS.map(f => f.name)).size === N)
  check('C11 养护条目唯一', new Set(_PLANTCARE).size === _PLANTCARE.length)

  // ★ 核心：连续 N 天（一个完整周期）不得重复
  const seen = new Map()
  let firstDupAt = -1
  for (let d = 0; d < N; d++) {
    const f = _rotPick(_FLOWERS, d, 0)
    if (!f) { firstDupAt = d; break }
    if (seen.has(f.name)) { firstDupAt = d; break }
    seen.set(f.name, d)
  }
  check('C12 ★连续 ' + N + ' 天（一个周期）内零重复',
    firstDupAt < 0 && seen.size === N,
    '首次重复出现在第 ' + firstDupAt + ' 天；唯一数=' + seen.size + '/' + N)

  // 周期内恰好覆盖池中每一项一次（等价 C12，但用「覆盖」口径再确认一遍）
  const cover = new Set()
  for (let d = 0; d < N; d++) cover.add(_rotPick(_FLOWERS, d, 0).name)
  check('C13 一个周期恰好覆盖池中每一种花一次', cover.size === N, 'cover=' + cover.size)

  /* ★ 用户的原始诉求是「一年 365 天不重复」⇒ 直接按**日历天**口径验一遍，
   *   而不是只验「一个周期」（周期长度 = 池子大小，两者不是一回事）。
   *   闰年 366 天也要覆盖：取 366 天窗口，且起点选在周期中段（跨周期边界）。 */
  for (const span of [365, 366]) {
    let dup = 0
    const win = new Set()
    const start = Math.floor(N / 3)      // 故意跨周期边界，防「只在 [0,N) 内成立」
    for (let d = start; d < start + span; d++) {
      const nm = _rotPick(_FLOWERS, d, 0).name
      if (win.has(nm)) dup++
      win.add(nm)
    }
    let dupCare = 0
    const winc = new Set()
    for (let d = start; d < start + span; d++) {
      const v = _rotPick(_PLANTCARE, d, 0)
      if (winc.has(v)) dupCare++
      winc.add(v)
    }
    check('C13' + (span === 365 ? 'a' : 'b') + ' ★连续 ' + span + ' 天（跨周期起点）花卉零重复',
      dup === 0, '重复 ' + dup + ' 次，唯一数=' + win.size)
    check('C13' + (span === 365 ? 'c' : 'd') + ' ★连续 ' + span + ' 天（跨周期起点）养护零重复',
      dupCare === 0, '重复 ' + dupCare + ' 次，唯一数=' + winc.size)
  }

  // 第 N 天 = 第 0 天：证明是「周期轮转」而不是「永不重复」（永不重复在数学上做不到）
  check('C14 第 0 天 == 第 N 天（周期边界确定）',
    _rotPick(_FLOWERS, 0, 0).name === _rotPick(_FLOWERS, N, 0).name,
    _rotPick(_FLOWERS, 0, 0).name + ' vs ' + _rotPick(_FLOWERS, N, 0).name)

  // 养护池同理
  const pseen = new Set()
  let pd = 0
  for (let d = 0; d < _PLANTCARE.length; d++) {
    const v = _rotPick(_PLANTCARE, d, 0)
    if (pseen.has(v)) pd++
    pseen.add(v)
  }
  check('C15 养护知识一个周期内零重复', pd === 0, '重复 ' + pd + ' 次')

  // 🎯 纯日期函数：同一天任意时刻取到同一条（早/午/晚三个时段内容一致）
  // ⚠️ 两个坑（守卫自己踩过）：
  //   ① 时刻要按「时, 分」两个参数构造 —— 只传一个 1439 会溢出成第二天；
  //   ② 必须用**本地**构造函数（`new Date(y, m, d, h, mi)`），不能用 Date.UTC ——
  //      因为 `_bjDayIndex` 读的是 `getFullYear/getMonth/getDate` 这些**本地** getter
  //      （`_bjNow()` 返回的正是「本地读数 = 北京时间」的 Date）。用 Date.UTC 构造时，
  //      本机若在东八区，23:59Z 的本地读数已经跨到第二天 ⇒ 守卫假红。
  const sameDay = [[0, 0], [0, 1], [6, 0], [12, 0], [23, 59]]
    .map(([h, mi]) => _bjDayIndex(new Date(2026, 9, 6, h, mi)))
  check('C16 同一日内任意时刻日序相同（纯日期函数，早/午/晚取到同一朵花）',
    new Set(sameDay).size === 1, sameDay.join(','))
  // 日序只按「日历天」推进：同日 00:00 与 23:59 必须等价，跨 1 天恰好 +1。
  // （若把小时/毫秒误当成日单位，这条必红 —— 只断言「同日相等」抓不到，因为 floor 会吃掉小于一天的量）
  const dBase = _bjDayIndex(new Date(2026, 9, 6, 0, 0))
  let dayStepOk = true
  for (let k = 0; k <= 5; k++) {
    if (_bjDayIndex(new Date(2026, 9, 6 + k, 23, 59)) - dBase !== k) { dayStepOk = false; break }
    if (_bjDayIndex(new Date(2026, 9, 6 + k, 0, 0)) - dBase !== k) { dayStepOk = false; break }
  }
  check('C17 日序严格按日历天推进：同日 00:00 ≡ 23:59，跨 N 天恰好 +N', dayStepOk)

  // 确定性：同参数多次取值一致；且**换一个全新沙箱**（模拟另一个云函数实例）结果也一致
  const a1 = _rotPick(_FLOWERS, 123, 0).name
  const a2 = _rotPick(_FLOWERS, 123, 0).name
  const rot2 = loadRotation()
  const a3 = rot2._rotPick(rot2._FLOWERS, 123, 0).name
  check('C18 确定性：同参数一致 + 新进程（新沙箱）结果一致 ⇒ 预览 == 到点发送',
    a1 === a2 && a1 === a3, [a1, a2, a3].join(' / '))

  // 洗牌确实是置换（不丢项、不增项）
  const shuffled = _rotShuffle(_FLOWERS).map(f => f.name).sort().join(',')
  check('C19 洗牌是置换（排序后与池完全一致，不丢不重）',
    shuffled === _FLOWERS.map(f => f.name).sort().join(','))

  // 基准日之前的负日序也要能取到（不能崩、不能越界）
  let negOk = true
  try {
    for (const d of [-1, -7, -N, -N * 3 - 5]) {
      const f = _rotPick(_FLOWERS, d, 0)
      if (!f || needFields.some(k => !f[k])) { negOk = false; break }
    }
  } catch (e) { negOk = false }
  check('C20 负日序（基准日之前）不崩且落在池内', negOk)
  // 🎯 任意「连续 N 天」窗口都必须恰好覆盖全池一次 —— **包括跨基准日的窗口**。
  //    只扫 [0, N) 抓不到「负数段与正数段重叠」这类取模写错（例如写成 Math.abs 取模：
  //    第 -1 天与第 +1 天会落到同一朵花，而 [0,N) 窗口内一切正常）。
  let crossOk = true
  const badStarts = []
  for (const start of [-3, -1 - N, -N, -5, -2 * N + 7]) {
    const s = new Set()
    for (let d = start; d < start + N; d++) s.add(_rotPick(_FLOWERS, d, 0).name)
    if (s.size !== N) { crossOk = false; badStarts.push(start) }
  }
  check('C21 任意「连续 N 天」窗口（含跨基准日的负日序）都恰好覆盖全池一次',
    crossOk, '失效窗口起点：' + badStarts.join(','))

  // 空池 / 非法入参不能抛（防御：池被误清空时任务是降级而不是崩）
  let safe = true
  try {
    if (_rotPick([], 5, 0) !== null) safe = false
    if (_rotPick(_FLOWERS, NaN, 0) === undefined) safe = false
    if (_rotPick(_FLOWERS, undefined, 0) === undefined) safe = false
  } catch (e) { safe = false }
  check('C22 空池 / NaN / undefined 日序不抛错且返回可用值', safe)
}

/* ════════════════════════════════════════════════════
 * D. 两端渲染同口径（同一份假数据分别真跑，逐行 ===）
 * ════════════════════════════════════════════════════ */
section('D. 云端 sections ↔ 前端 _moduleLines 逐行比对')

/* 云端：抠出 `if (data.dailyflower) { … }` 整块并真跑 */
const cloudDailyFlowerBlock = (() => {
  const m = /  if \(data\.dailyflower\) \{[\s\S]*?\n  \}/.exec(apiC)
  return m ? m[0] : null
})()
/* 云端：单行式 `if (data.X) sections.push({ … })` */
function cloudPushLine (key) {
  const m = new RegExp('  if \\(data\\.' + key + '\\) sections\\.push\\(\\{[^\\n]*\\}\\)').exec(apiC)
  return m ? m[0] : null
}
const cloudFlowerLine = cloudPushLine('flower')
const cloudPlantcareLine = cloudPushLine('plantcare')

check('D0 提取自证：云端三段渲染代码均已抽取',
  !!(cloudDailyFlowerBlock && cloudFlowerLine && cloudPlantcareLine),
  [cloudDailyFlowerBlock && 'dailyflower', cloudFlowerLine && 'flower', cloudPlantcareLine && 'plantcare']
    .filter(Boolean).join(', '))

/* 前端：抠出 `case 'X': return [ … ].filter(Boolean)` 并包成普通函数真跑 */
function pageBranch (key) {
  const m = new RegExp("      case '" + key + "': return \\[[\\s\\S]*?\\n      \\]\\.filter\\(Boolean\\)").exec(pageC)
  return m ? m[0] : null
}
const pageDailyFlower = pageBranch('dailyflower')
const pageFlower = pageBranch('flower')
check('D1 提取自证：前端两个分支均已抽取', !!(pageDailyFlower && pageFlower),
  [pageDailyFlower && 'dailyflower', pageFlower && 'flower'].filter(Boolean).join(', '))

/* 真跑云端：把块塞进沙箱，喂 data，取 sections[0].lines */
function runCloudLines (code, dataObj) {
  const src = 'const data = ' + JSON.stringify(dataObj) + '\n'
    + 'const sections = []\n'
    + (Array.isArray(code) ? code.join('\n') : code) + '\n'
    + 'module.exports = sections\n'
  const m = { exports: {} }
  vm.runInNewContext(src, { module: m, exports: m.exports, Date, Math, Number, Array, Object, JSON, console })
  return (m.exports[0] || {}).lines || []
}
/* 真跑前端：把 `case 'X': return [...]` 换成 `return [...]` 再包成函数 */
function runPageLines (branch) {
  const body = branch.replace(/^      case '[a-zA-Z]+': /, '      ')
  const src = 'function _ml (v) {\n' + body + '\n}\nmodule.exports = _ml\n'
  const m = { exports: {} }
  vm.runInNewContext(src, { module: m, exports: m.exports, Date, Math, Number, Array, Object, JSON, console })
  return m.exports
}

if (cloudDailyFlowerBlock && pageDailyFlower) {
  const cLines = runCloudLines(cloudDailyFlowerBlock, { dailyflower: FAKE })
  const fLines = runPageLines(pageDailyFlower)(FAKE)
  check('D2 ★每日一花：云端 sections 与前端 _moduleLines 逐行完全一致（含别名）',
    JSON.stringify(cLines) === JSON.stringify(fLines),
    '云端=' + JSON.stringify(cLines) + ' 前端=' + JSON.stringify(fLines))
  check('D3 每日一花渲染出 6 行（花名科属/花期光照/浇水/花语/养护/小知识）',
    cLines.length === 6, 'len=' + cLines.length)

  const cNo = runCloudLines(cloudDailyFlowerBlock, { dailyflower: NO_ALIAS })
  const fNo = runPageLines(pageDailyFlower)(NO_ALIAS)
  check('D4 无别名时两端同样一致（alias 空分支不会一端加括号一端不加）',
    JSON.stringify(cNo) === JSON.stringify(fNo) && cNo[0].indexOf('（') < 0,
    '云端=' + JSON.stringify(cNo) + ' 前端=' + JSON.stringify(fNo))
}
if (cloudFlowerLine && pageFlower) {
  const cLines = runCloudLines([cloudFlowerLine], { flower: FAKE })
  const fLines = runPageLines(pageFlower)(FAKE)
  check('D5 ★花语花识：云端 sections 与前端 _moduleLines 逐行完全一致',
    JSON.stringify(cLines) === JSON.stringify(fLines),
    '云端=' + JSON.stringify(cLines) + ' 前端=' + JSON.stringify(fLines))
  check('D6 花语花识渲染出 3 行（花名花语/科属花期/小知识）', cLines.length === 3, 'len=' + cLines.length)
}
if (cloudPlantcareLine) {
  const cLines = runCloudLines([cloudPlantcareLine], { plantcare: '浇水：见干见湿' })
  check('D7 养护知识是「单行一段」，且前端走同一口径',
    cLines.length === 1 && cLines[0] === '浇水：见干见湿' &&
    /case 'plantcare':[\s\S]{0,80}return \[String\(v\)\]/.test(pageC),
    JSON.stringify(cLines))
}

/* E. 段标签与模块 label **逐字**同口径（正文里的标题别跟列表里对不上） */
section('E. 段标签 ↔ 模块 label 逐字同口径')
check('E1 云端「每日一花」段标签 == 前端 图标+文案（' + expectLabel('dailyflower') + '）',
  cloudLabelOf('dailyflower') === expectLabel('dailyflower'),
  '云端=「' + cloudLabelOf('dailyflower') + '」')
check('E2 云端「花语花识」段标签 == 前端 图标+文案（' + expectLabel('flower') + '）',
  cloudLabelOf('flower') === expectLabel('flower'), '云端=「' + cloudLabelOf('flower') + '」')
check('E3 云端「养护知识」段标签 == 前端 图标+文案（' + expectLabel('plantcare') + '）',
  cloudLabelOf('plantcare') === expectLabel('plantcare'), '云端=「' + cloudLabelOf('plantcare') + '」')
// 「模块键 → 该行原始文本」：E4/E5 用它查 default 标记，避免每次现写正则
const modRaw = {}
if (dailyModsObj) {
  const re = /^\s{2}([A-Za-z][A-Za-z0-9_]*):\s*\{[^}]*\}/gm
  let m
  while ((m = re.exec(dailyModsObj))) modRaw[m[1]] = m[0]
}
check('E4 每日一花默认不勾选（老配置的存量群不该被塞新内容）',
  /default:\s*false/.test(modRaw.dailyflower || ''), modRaw.dailyflower || 'null')
check('E5 三个花卉模块默认都不勾选（用户按需开启）',
  FLOWER_KEYS.every(k => /default:\s*false/.test(modRaw[k] || '')),
  FLOWER_KEYS.map(k => k + '=' + (/default:\s*false/.test(modRaw[k] || '') ? 'false' : 'MISSING')).join(' '))


/* ════════════════════════════════════════════════════
 * F. 端到端：真跑今天的生成路径
 *    前面几组都是「零件级」断言（函数对、接线对、渲染对），这一组是唯一能回答
 *    「**今天**群里到底会看到哪一朵花」的断言 —— 把真实的 `_dailyModules` 在沙箱里
 *    真跑一遍（只勾花卉三模块，不碰联网分支），拿它和轮转函数的结果对账。
 * ════════════════════════════════════════════════════ */
section('F. 端到端真跑生成路径（今天会推哪一朵花）')

const fnBjNow = extractFn(apiC, '_bjNow')
const fnBjDateStr = extractFn(apiC, '_bjDateStr')
const fnHashMod = extractFn(apiC, '_hashMod')
const declEpoch = (() => { const m = /const _ROT_EPOCH_MS = [^\n]+/.exec(apiC); return m ? m[0] : null })()
// ⚠️ 错位量是**具名常量**，_dailyModules 会引用它 ⇒ 沙箱里必须一起提供，否则 ReferenceError
const declSideOffset = (() => { const m = /const FLOWER_SIDE_OFFSET = [^\n]+/.exec(apiC); return m ? m[0] : null })()
check('F0 提取自证：_dailyModules / _bjNow / _bjDateStr / _hashMod / _ROT_EPOCH_MS / FLOWER_SIDE_OFFSET 全部就位',
  !!(dailyModulesFn && fnBjNow && fnBjDateStr && fnHashMod && declEpoch && declSideOffset))

/* ⚠️ `_dailyModules` 是 **async** ⇒ 必须 await，否则拿到的是 Promise
 *    （第一版就栽在这：`Object.keys(promise)` 恒为空数组，断言全部假红） */
;(async function () {
  let e2e = null
  if (dailyModulesFn && fnBjNow && fnBjDateStr && fnHashMod && declEpoch && declSideOffset && declFlowers && declPlantcare) {
    try {
      const src = [fnBjNow, fnBjDateStr, fnHashMod, declFlowers, declPlantcare, declSideOffset, declEpoch,
        fnDayIndex, fnShuffle, 'const _ROT_DECKS = new Map()', fnPick, dailyModulesFn,
        'module.exports = { _dailyModules, _bjNow, _bjDayIndex, _rotPick, _FLOWERS, _PLANTCARE }'].join('\n')
      const m = { exports: {} }
      vm.runInNewContext(src, { module: m, exports: m.exports, Date, Math, Map, Number, Array, Object, JSON, Promise, Set, console })
      const need = ['dailyflower', 'flower', 'plantcare']
      const out = await m.exports._dailyModules('', '北京', { modules: need.slice() })
      const api = m.exports
      const dayIdx = api._bjDayIndex(api._bjNow())
      e2e = { out: out, dayIdx: dayIdx, api: api }
      // 同日再跑一遍：结果必须完全一致（预览与到点发送走的是同一个函数）
      const out2 = await m.exports._dailyModules('', '北京', { modules: need.slice() })
      check('F7 同一天连跑两次结果一致（预览 == 到点发送）',
        JSON.stringify(out2.dailyflower) === JSON.stringify(out.dailyflower))
    } catch (e) { check('F1 _dailyModules 可在沙箱中真跑', false, String(e && e.message)) }
  }

  if (e2e) {
    const { out, dayIdx, api } = e2e
    const todayName = api._rotPick(api._FLOWERS, dayIdx, 0).name
    check('F1 ★今天的生成路径真的产出了 dailyflower / flower / plantcare 三个键',
      !!(out.dailyflower && out.flower && out.plantcare),
      'keys=' + Object.keys(out).join(','))
    check('F2 ★「每日一花」今天推的就是轮转算出来的那一种（' + todayName + '）',
      !!(out.dailyflower && out.dailyflower.name === todayName),
      '实际=' + ((out.dailyflower || {}).name || 'null'))
    // ⚠️ 这里只断言「两者不同」；「必须相隔 ≥7 天」由 C6b 按**真实调用点的 offset** 覆盖
    //     （写死 offset 再断言会让「改了错位量」这件事变成假红）
    check('F3 「花语花识」今天与「每日一花」不是同一种',
      !!(out.flower && out.dailyflower) && out.flower.name !== out.dailyflower.name,
      'flower=' + ((out.flower || {}).name || 'null') + ' dailyflower=' + todayName)
    check('F4 「养护知识」今天产出一条非空文本',
      typeof out.plantcare === 'string' && out.plantcare.length >= 10,
      JSON.stringify(out.plantcare || '').slice(0, 60))
    check('F5 今天这条「每日一花」的 8 个字段都可直接渲染（无 undefined）',
      !!(out.dailyflower && ['name', 'family', 'bloom', 'light', 'water', 'meaning', 'care', 'tip']
        .every(k => typeof out.dailyflower[k] === 'string' && out.dailyflower[k].length > 0)),
      JSON.stringify(out.dailyflower || {}).slice(0, 120))
    check('F6 未勾选的模块不会被顺带产出（不勾 news/weather ⇒ 不带联网取数）',
      !out.weather && !out.news && !out.history, 'keys=' + Object.keys(out).join(','))
  }

  console.log('\n────────────────────────────────────────────')
  console.log((fail === 0 ? '✅ 全部通过' : '❌ 存在失败') + '：' + pass + ' 通过 / ' + fail + ' 失败')
  process.exit(fail === 0 ? 0 : 1)
})()
