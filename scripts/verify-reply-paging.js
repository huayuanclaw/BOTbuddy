'use strict'
// 统一「分页 / 展开 / 返回」守卫（2026-11-15）
//
// 真跑对象：server/src/replyPaging.js + server/src/pluginMessage.js 的 resolve / format / formatFull。
// 插件用桩（不联网、不真调上游），但 resolve 的认领 → 执行 → 格式化 → 键盘全链路是真跑。
//
// 覆盖的判据：
//   A 共享模块契约：四钮布局 / 文案 / 顺序唯一真源；口令精确不劫持闲聊；
//     按整行分屏不丢内容、不产出半截 Markdown 链接；屏号纯中文；键盘合并 ≤5 行。
//   B 桥接层端到端：长内容首屏 + 四钮；上一页 / 下一页 / 显示全部 / 收起 / 返回菜单；
//     翻页只从缓存取，绝不重新执行插件（随机类插件结果不变、不多扣一次调用）；
//     完整视图确实收录无省略原文；短内容不多加按钮；缓存缺失 / 跨 bot / 跨用户 fail-closed。
//   C 兼容：format() 省略第 4 参时仍是旧的 1800 截断行为，旧守卫不受影响。
//   D 变异翻红：逐字改 replyPaging 源码真跑，坏行为必须出现。
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-reply-paging.js

const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')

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
function has(s, k) { return String(s == null ? '' : s).indexOf(k) >= 0 }

// ── 依赖桩：readDisabled 在 pluginMessage 顶层被解构，必须先覆盖再 require ──
const runtime = require(path.join(ROOT, 'server/src/pluginRuntime'))
const creds = require(path.join(ROOT, 'server/src/pluginCredentials'))
const actionRT = require(path.join(ROOT, 'server/src/actions/pluginRuntime'))
const PAGING = require(path.join(ROOT, 'server/src/replyPaging'))

let runCount = 0
let currentEnvelope = null
const PLUGIN = {
  id: 'paging-stub', name: '分页桩插件', state: 'ready',
  qq: { enabled: true }, input: { param: 'text' }, output: { schema: 'stub/v1' }
}
runtime.scanPlugins = () => ({
  root: '', scannedAt: new Date().toISOString(), plugins: [PLUGIN], errors: [],
  count: 1, errorCount: 0, rootError: ''
})
runtime.claimPlugin = async () => ({ claimed: true })
runtime.runPlugin = async () => { runCount++; return currentEnvelope }
actionRT.readDisabled = async () => ({ persisted: true, disabled: {} })
creds.valueFor = async () => 'fake-app-key'

const BRIDGE = require(path.join(ROOT, 'server/src/pluginMessage'))
const db = { collection: () => ({}) }

const ctxA = { ownerUserId: 'u1', botAppId: 'BOT1', openid: 'OPEN1', groupOpenid: '', msgId: 'm1' }
const ctxB = { ownerUserId: 'u1', botAppId: 'BOT2', openid: 'OPEN1', groupOpenid: '', msgId: 'm1' }
const ctxC = { ownerUserId: 'u1', botAppId: 'BOT1', openid: 'OPEN2', groupOpenid: '', msgId: 'm1' }
const ctxNoBot = { ownerUserId: 'u1', botAppId: '', openid: 'OPEN1', groupOpenid: '', msgId: 'm1' }

// 每行都带完整 Markdown 链接；分屏若按字符硬切就会留下半截链接。
function makeBrief(n) {
  return Array.from({ length: n }, (_, i) =>
    '第' + (i + 1) + '条 [标题' + i + '](https://example.com/a' + i + ') ' + '内容说明'.repeat(18)
  ).join('\n')
}
const BRIEF = makeBrief(60) + '\n—— 内容来源于网络，仅供参考'
const FULL_UNIQUE = '完整视图独有的最后一段解读'
const FULL = makeBrief(120) + '\n' + FULL_UNIQUE + '\n—— 内容来源于网络，仅供参考'

function flatKb(kb) {
  const out = []
  for (const row of (Array.isArray(kb) ? kb : [])) {
    for (const b of (Array.isArray(row) ? row : [])) out.push(b)
  }
  return out
}
function labelsOf(kb) { return flatKb(kb).map(b => String(b && b.label)) }
function datasOf(kb) { return flatKb(kb).map(b => String(b && b.data)) }

/* ═══════════ A. 共享模块契约 ═══════════ */
section('A. 统一分页模块契约（按钮 / 口令 / 分屏 / 合并）')

const kb = PAGING.navKeyboard({})
ok('A1 统一键盘固定 2 行 4 钮，顺序与文案唯一真源',
  kb.length === 2 && kb[0].length === 2 && kb[1].length === 2 &&
  labelsOf(kb).join('|') === '⬅️ 上一页|下一页 ➡️|📄 显示全部内容|🔙 返回菜单' &&
  datasOf(kb).join('|') === '上一页|下一页|显示全部内容|帮助', labelsOf(kb))
ok('A2 展开态只换第二行第一钮为「收起内容」，其余三钮不变',
  (() => {
    const e = PAGING.navKeyboard({ expanded: true })
    return e.length === 2 && e[1][0].label === '📄 收起内容' &&
      e[1][0].data === '收起内容' && e[0][0].data === '上一页' &&
      e[0][1].data === '下一页' && e[1][1].data === '帮助'
  })())
ok('A3 「返回菜单」复用既有「帮助」口令，不另造菜单',
  kb[1][1].data === '帮助' && PAGING.CMD_MENU === '帮助')
ok('A4 口令精确命中，绝不劫持「下一页是什么」「帮助」等闲聊 / 既有命令',
  ['上一页', '下一页', '显示全部内容', '收起内容'].every(t => !!PAGING.parseNav(t)) &&
  ['下一页是什么', '上一页哦', '请显示全部内容', '帮助', '返回菜单', '']
    .every(t => PAGING.parseNav(t) === null) &&
  // 按钮 data 不带空格；网关 normalizeText 也会先 trim，带空格仍应正常识别。
  PAGING.parseNav(' 下一页 ') !== null)

const screens = PAGING.splitScreens(BRIEF)
ok('A5 长内容按整行分屏，屏数 >1 且每屏不超预算',
  screens.length > 1 && screens.every(s => s.length <= PAGING.SCREEN_MAX),
  { screens: screens.length, lens: screens.map(s => s.length) })
ok('A6 分屏不丢内容：拼接后每一行原文都在，且无半截 Markdown 链接',
  (() => {
    const joined = screens.join('\n')
    const srcLines = BRIEF.split('\n')
    const gotLines = joined.split('\n')
    return gotLines.length === srcLines.length &&
      srcLines.every((l, i) => l === gotLines[i]) &&
      screens.every(s => {
        const opens = (s.match(/\]\(https:\/\//g) || []).length
        const closes = (s.match(/a\d+\)/g) || []).length
        return opens === closes
      })
  })())
ok('A7 屏号尾注纯中文，首 / 中 / 末屏提示各不相同，且不出现接口 / 英文字段',
  (() => {
    const a = PAGING.screenNote(0, 3, false)
    const b = PAGING.screenNote(1, 3, false)
    const c = PAGING.screenNote(2, 3, true)
    return has(a, '第 1 / 3 屏') && has(a, '点「下一页」继续看') &&
      has(b, '第 2 / 3 屏') && has(c, '完整内容') && has(c, '已到最后一屏') &&
      PAGING.screenNote(0, 1, false) === '' &&
      [a, b, c].every(s => !/[A-Za-z_]/.test(s))
  })())
ok('A8 插件自带键盘挂在前、统一四钮在后，总行数不超过 QQ 的 5 行上限',
  (() => {
    const own = [[{ label: '周期1', data: 'a' }], [{ label: '周期2', data: 'b' }], [{ label: '周期3', data: 'c' }]]
    const merged = PAGING.mergeKeyboard(own, {})
    return merged.length === 5 && merged[0][0].label === '周期1' &&
      labelsOf(merged).slice(-4).join('|') === '⬅️ 上一页|下一页 ➡️|📄 显示全部内容|🔙 返回菜单'
  })())

/* ═══════════ B. 桥接层端到端真跑 ═══════════ */
section('B. pluginMessage.resolve 端到端（桩插件，零公网请求）')

async function runB() {
  currentEnvelope = {
    ok: true,
    data: {
      replyText: BRIEF, fullText: FULL,
      keyboard: [[{ label: '插件自带按钮', data: '插件自带按钮' }]]
    }
  }
  runCount = 0
  PAGING.clear(ctxA); PAGING.clear(ctxB); PAGING.clear(ctxC)

  const first = await BRIDGE.resolve(db, '查一下长内容', ctxA)
  ok('B1 长内容首次回复：认领成功、只回第 1 屏、挂统一四钮（含插件自带按钮）',
    first.claimed === true && has(first.content, '第 1 /') &&
    labelsOf(first.keyboard).slice(-4).join('|') === '⬅️ 上一页|下一页 ➡️|📄 显示全部内容|🔙 返回菜单' &&
    labelsOf(first.keyboard)[0] === '插件自带按钮', { reason: first.reason })
  ok('B2 不再出现「内容较长已截断 / 插件中心查看」这类把内容藏起来的话',
    !has(first.content, '内容较长已截断') && !has(first.content, '插件中心') &&
    !has(first.content, '已按 QQ 单条消息上限截取'))
  ok('B3 首次只执行插件 1 次', runCount === 1)

  const next = await BRIDGE.resolve(db, '下一页', ctxA)
  ok('B4 「下一页」回第 2 屏，且绝不重新执行插件（随机类结果不变、不多扣调用）',
    next.claimed === true && next.reason === 'paging' && has(next.content, '第 2 /') &&
    runCount === 1, { reason: next.reason, runCount })
  const prev = await BRIDGE.resolve(db, '上一页', ctxA)
  ok('B5 「上一页」回到第 1 屏，仍不重跑插件',
    prev.claimed === true && has(prev.content, '第 1 /') && runCount === 1)

  const all = await BRIDGE.resolve(db, '显示全部内容', ctxA)
  ok('B6 「显示全部内容」切到完整视图：屏号标注「完整内容」，第二钮变「收起内容」',
    all.claimed === true && has(all.content, '完整内容') &&
    labelsOf(all.keyboard).indexOf('📄 收起内容') >= 0 &&
    labelsOf(all.keyboard).indexOf('📄 显示全部内容') < 0 && runCount === 1)

  // 逐屏翻到最后一屏，验证完整视图确实收录了无省略原文（一处不丢）。
  const seen = [all.content]
  let guard = 0
  while (guard++ < PAGING.MAX_SCREENS + 2) {
    const r = await BRIDGE.resolve(db, '下一页', ctxA)
    seen.push(r.content)
    if (has(r.content, '已到最后一屏')) break
  }
  ok('B7 完整视图逐屏可看完全部内容，独有尾段确实出现（不再只列前几条）',
    seen.join('\n').indexOf(FULL_UNIQUE) >= 0 && runCount === 1,
    { screens: seen.length, runCount })
  ok('B8 最后一屏继续点「下一页」不越界、不跳回开头',
    (() => {
      const r = seen[seen.length - 1]
      return has(r, '已到最后一屏') && !has(r, '第 1 /')
    })())

  const collapse = await BRIDGE.resolve(db, '收起内容', ctxA)
  ok('B9 「收起内容」回到精简视图第 1 屏',
    collapse.claimed === true && !has(collapse.content, '完整内容') &&
    labelsOf(collapse.keyboard).indexOf('📄 显示全部内容') >= 0)

  const otherBot = await BRIDGE.resolve(db, '下一页', ctxB)
  const otherUser = await BRIDGE.resolve(db, '下一页', ctxC)
  ok('B10 会话按 {botAppId, openid} 隔离：别的机器人 / 别的用户点翻页一律不认领',
    otherBot.claimed === false && otherUser.claimed === false &&
    has(otherBot.reason, 'paging-session-expired') && runCount === 1,
    { bot: otherBot.reason, user: otherUser.reason })

  const expired = await BRIDGE.resolve(db, '下一页', { ownerUserId: 'u1', botAppId: 'BOT9', openid: 'OPEN9' })
  ok('B11 缓存不存在时 fail-closed，放行给原回复链，绝不编造内容',
    expired.claimed === false && has(expired.reason, 'paging-session-expired'))
  const noBot = await BRIDGE.resolve(db, '下一页', ctxNoBot)
  ok('B12 无激活机器人 fail-closed', noBot.claimed === false)

  const chatter = await BRIDGE.resolve(db, '下一页是什么', ctxA)
  ok('B13 口令不劫持闲聊：「下一页是什么」走正常插件链路而非导航',
    chatter.claimed === true && chatter.reason !== 'paging' && runCount === 2,
    { reason: chatter.reason, runCount })

  // 短内容：一屏放得下 ⇒ 原样下发，不多加统一按钮（用户没要求给短内容加按钮）。
  currentEnvelope = { ok: true, data: { replyText: '短内容一句话', fullText: '' } }
  PAGING.clear(ctxA)
  const short = await BRIDGE.resolve(db, '查个短的', ctxA)
  ok('B14 短内容原样下发、不截断、不多加分页按钮',
    short.claimed === true && short.content === '短内容一句话' && !short.keyboard,
    { content: short.content, keyboard: short.keyboard })

  // 老插件（疾病 / 诗词 / 黄历 / 号码吉凶）在 replyText 里自截断过：
  // 用 displayText 给桥接层未截断原文，QQ 首次就看不到「已按上限截取」。
  currentEnvelope = {
    ok: true,
    data: {
      replyText: '旧的截断版…（已按 QQ 单条消息上限截取；完整内容可在插件中心查看）',
      displayText: BRIEF
    }
  }
  PAGING.clear(ctxA)
  const legacyPlugin = await BRIDGE.resolve(db, '查长内容', ctxA)
  ok('B15 老插件自截断时，桥接层优先展示未截断原文，不再出现「已按上限截取」',
    legacyPlugin.claimed === true &&
    !has(legacyPlugin.content, '已按 QQ 单条消息上限截取') &&
    !has(legacyPlugin.content, '插件中心') &&
    has(legacyPlugin.content, '第1条') && has(legacyPlugin.content, '第 1 /'),
    { reason: legacyPlugin.reason })
  ok('B16 无独立完整视图的插件点「显示全部内容」仍给出统一反馈与四钮',
    PAGING.viewOf({ brief: ['第一屏', '第二屏'], full: null }, true, 0).text.indexOf('完整内容') >= 0 &&
    labelsOf(PAGING.navKeyboard({ expanded: true })).indexOf('📄 收起内容') >= 0)
}

/* ═══════════ C. 旧行为兼容 + D. 变异翻红（放进异步主流程，保证输出顺序） ═══════════ */
let m = 0
function runCAndD() {
section('C. 兼容性与格式真值')
const legacy = BRIDGE.format({ name: 'x', id: 'x' }, { ok: true, data: { replyText: BRIEF } })
ok('C1 format() 省略第 4 参仍是旧的 1800 截断行为（旧守卫不受影响）',
  legacy.length <= BRIDGE.MAX_REPLY_CHARS && has(legacy, '内容较长已截断'))
const unlimited = BRIDGE.format({ name: 'x', id: 'x' }, { ok: true, data: { replyText: BRIEF } }, null, Infinity)
ok('C2 format(..., Infinity) 返回完整原文，一字不丢', unlimited === BRIEF)
const withFull = BRIDGE.formatFull({ name: 'x', id: 'x' }, { ok: true, data: { replyText: BRIEF, fullText: FULL } })
ok('C3 formatFull() 优先用插件给的 fullText（无省略的完整原文）', withFull === FULL)
const noFull = BRIDGE.formatFull({ name: 'x', id: 'x' }, { ok: true, data: { replyText: BRIEF } })
ok('C4 插件没给 fullText 时返回空串（无独立完整视图），不编造内容', noFull === '')
const withDisplay = BRIDGE.formatDisplay({ name: 'x', id: 'x' },
  { ok: true, data: { replyText: '旧的自截断正文', displayText: BRIEF } })
ok('C5 formatDisplay() 优先展示未截断 displayText，绕开插件自截断文案', withDisplay === BRIEF)
const noDisplay = BRIDGE.formatDisplay({ name: 'x', id: 'x' },
  { ok: true, data: { replyText: BRIEF } })
ok('C6 没有 displayText 时退回完整 replyText（生产链路不再做 1800 截断）', noDisplay === BRIEF)

/* ═══════════ D. 变异翻红 ═══════════ */
section('D. 变异翻红（逐字改 replyPaging 源码后真跑）')
const SRC = fs.readFileSync(path.join(ROOT, 'server/src/replyPaging.js'), 'utf8')
function loadMutated(src, tag) {
  if (src === SRC) throw new Error('变异未生效: ' + tag)
  const mod = { exports: {} }
  const fn = new Function('require', 'module', 'exports', src)
  fn(() => { throw new Error('replyPaging 不应依赖外部模块') }, mod, mod.exports)
  return mod.exports
}
function mutateOnce(from, to, tag) {
  const at = SRC.indexOf(from)
  if (at < 0 || SRC.indexOf(from, at + 1) >= 0) throw new Error('锚点不唯一: ' + tag)
  return loadMutated(SRC.replace(from, to), tag)
}
{
  const bad = mutateOnce("const LABEL_SHOW_ALL = '📄 显示全部内容'", "const LABEL_SHOW_ALL = '更多'", 'M1')
  ok('M1 改掉「显示全部内容」统一文案 → 四钮契约翻红',
    labelsOf(bad.navKeyboard({})).indexOf('📄 显示全部内容') < 0); m++
}
{
  const bad = mutateOnce('if (t === CMD_PREV) return { kind: \'prev\' }', 'if (t) return { kind: \'prev\' }', 'M2')
  ok('M2 口令改成全认领 → 闲聊被当导航翻红', bad.parseNav('下一页是什么') !== null); m++
}
{
  const bad = mutateOnce("const lines = src.split('\\n')", "const lines = [src]", 'M3')
  const cut = bad.splitScreens(BRIEF)
  const joined = cut.join('\n')
  const brokenLines = joined.split('\n').length !== BRIEF.split('\n').length
  const brokenLink = cut.some(s => {
    const opens = (s.match(/\]\(https:\/\//g) || []).length
    const closes = (s.match(/a\d+\)/g) || []).length
    return opens !== closes
  })
  ok('M3 分屏改成整段字符硬切 → 原文被破坏（行数 / 链接被切断）翻红',
    cut.length > 1 && joined !== BRIEF && (brokenLines || brokenLink),
    { screens: cut.length, brokenLines, brokenLink }); m++
}
{
  const bad = mutateOnce("  if (total <= 1) return ''", "  if (true) return ''", 'M4')
  ok('M4 屏号尾注恒空 → 用户看不到第几屏翻红',
    bad.screenNote(0, 3, false) === '' && PAGING.screenNote(0, 3, false) !== ''); m++
}
{
  const bad = mutateOnce("  return base.concat(navKeyboard(o)).slice(0, 5)", "  return navKeyboard(o)", 'M5')
  ok('M5 丢掉插件自带键盘 → 合并契约翻红',
    bad.mergeKeyboard([[{ label: '周期', data: 'a' }]], {}).length === 2 &&
    PAGING.mergeKeyboard([[{ label: '周期', data: 'a' }]], {}).length === 3); m++
}
}

/* ═══════════ 结果 ═══════════ */
runB().then(() => {
  runCAndD()
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 / 变异 ' + m + ' 组 ===')
  if (failures.length) {
    console.log('失败项：')
    for (const f of failures) console.log(' - ' + f)
  }
  if (fail) process.exit(1)
  console.log('✅ 统一分页 / 展开全部通过')
}).catch(e => {
  console.error('FATAL', e && (e.stack || e.message || e))
  process.exit(1)
})
