/**
 * 守卫：关键词订阅的推送目标（群 / 频道 / 私聊）—— 三端口径一致
 * ─────────────────────────────────────────────────────────────
 * 固化自 2026-10-08「关键词订阅的默认推送方式支持「推到频道」」。
 *
 * 为什么必须有这条守卫：本功能有**三个副本**在描述同一件事，任一处漏改都**不报错**：
 *   ① 小程序 keyword 页：PUSH_TOS_CFG 三态 + 全局配置存 pushTo/pushTargetType/pushTargetId；
 *   ② 云函数 qq-bot-api：config_get / config_set / scan / bot_add 四处归一 pushTo；
 *   ③ 本地 scheduler：按 sub.pushTo 分派 group / channel / c2c 三个发送出口。
 *
 * 本次修掉的两个「静默假功能」（都不抛错、界面看着正常）：
 *   ⚠️ 一：云端四处各自写两态三元（`pushTo === 'c2c' ? 'c2c' : KW_PUSH_DEFAULT`）
 *          ⇒ 加了「频道」这一态后，config_set/scan 会把 channel **静默降级成 group**
 *             （现象：小程序里选了「推到频道」，实际还是推到群）。
 *       → 收敛为唯一函数 _kwNormPushTo，本守卫 A2 是**反例断言**：除该函数外不得再有两态三元。
 *   ⚠️ 二：本地 bot 命令只上报关键词与发送者，**不传** pushTo / sources
 *          ⇒ 若云端 bot_add 直接落硬编码缺省，小程序里的「默认推送方式」「抓取来源」
 *             对群成员自助订阅**完全无效**（恒为群 + 固定来源），是个纯摆设。
 *       → bot_add 未显式指定时读全局配置回退；本守卫 C 段用 vm **真跑**该函数验回退。
 *
 * 反向陷阱（会被误修成 bug）：选了「推到频道」却没选具体频道时必须**拒收**，
 *   否则落库成「pushTo=channel + channelId=''」——启用着却永远不推，
 *   且本地 scheduler 只写 warning 日志、小程序界面看不出任何异常（B1 锁这条）。
 *
 * 运行：node scripts/verify-keyword-subscribe-target.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const API = P('cloudfunctions', 'qq-bot-api', 'index.js')
const KW_JS = P('miniprogram', 'pages', 'subscribe', 'keyword', 'index', 'index.js')
const KW_WXML = P('miniprogram', 'pages', 'subscribe', 'keyword', 'index', 'index.wxml')
const PY_CMD = P('src', 'modules', 'keyword_subscribe_cmd.py')
const SCHED = P('src', 'modules', 'scheduler.py')

const read = (p) => { const s = fs.readFileSync(p, 'utf8'); if (!s.trim()) throw new Error('空文件：' + p); return s }
const apiSrc = read(API)
const kwSrc = read(KW_JS)
const kwWxml = read(KW_WXML)
const pySrc = read(PY_CMD)
const schSrc = read(SCHED)

let pass = 0, fail = 0
function check (label, cond, detail) {
  if (cond) { pass++; console.log('  \u2705 ' + label) }
  else { fail++; console.log('  \u274c ' + label + (detail ? '  \u2192 ' + detail : '')) }
}
function section (t) { console.log('\n' + t) }

/* ── 工具：去注释（含字符串保护）＋按花括号配平取函数整段 ── */
function stripComments (src) {
  let out = '', i = 0
  while (i < src.length) {
    const c = src[i], d = src[i + 1]
    if (c === '\\' && d) { out += c + d; i += 2; continue }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; out += c; i++
      while (i < src.length) {
        const x = src[i]
        if (x === '\\') { out += x + (src[i + 1] || ''); i += 2; continue }
        out += x; i++
        if (x === q) break
      }
      continue
    }
    if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (c === '/' && d === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue }
    out += c; i++
  }
  return out
}
// 🚨 必须同时支持类方法简写（`_foo() {`，小程序 Page 里全是这种）与 `async function`，
//    否则 extractFn 返回空串 ⇒ 断言整段被跳过 ⇒ 守卫静默假绿。
function extractFn (src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(|(?:const|let|var)\\s+' + name + '\\s*=\\s*(?:async\\s*)?\\(?[^)]*\\)?\\s*=>')
  let m = re.exec(src)
  if (!m) m = new RegExp('^\\s{2}(?:async\\s+)?' + name + '\\s*\\([^)]*\\)\\s*\\{', 'm').exec(src)
  if (!m) return ''
  const start = m.index
  let i = src.indexOf('{', start + m[0].length - 1)
  if (i < 0) return ''
  let depth = 0, inStr = null, esc = false
  for (; i < src.length; i++) {
    const c = src[i]
    if (inStr) {
      if (esc) { esc = false; continue }
      if (c === '\\') { esc = true; continue }
      if (c === inStr) inStr = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(start, i + 1) }
  }
  return ''
}

const apiCode = stripComments(apiSrc)

// Python 函数整段：从 `async def name(` / `def name(` 起，按**缩进**配平到下一个同级（或更浅）的定义。
// 不能用 extractFn（那是按花括号配平的 JS 提取器，取 Python 会返回空串 ⇒ 断言静默假绿）。
function extractPyFn (src, name) {
  // ⚠️ 缩进捕获必须用 [ \t] 而非 \s：\s 含换行，会连上一行的空白一起吞进 indent，
  //    缩进虚高 ⇒ 首行之后立刻判定「缩进变浅」⇒ 只返回一小段（本次 F0 len=2 就是这么来的）。
  let m = new RegExp('^([ \\t]*)async[ \\t]+def[ \\t]+' + name + '[ \\t]*\\(', 'm').exec(src)
  if (!m) m = new RegExp('^([ \\t]*)def[ \\t]+' + name + '[ \\t]*\\(', 'm').exec(src)
  if (!m) return ''
  const indent = m[1].length
  const lines = src.slice(m.index).split('\n')
  const out = [lines[0]]
  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i]
    if (!ln.trim()) { out.push(ln); continue }
    const ind = ln.length - ln.replace(/^\s*/, '').length
    if (ind <= indent) break
    out.push(ln)
  }
  return out.join('\n')
}

/* ══════════════════════════════════════════════════════════════
 * A. 云端：三态归一的唯一口径
 * ══════════════════════════════════════════════════════════════ */
section('=== A. 云端 pushTo 三态归一（唯一函数，四处复用）===')
const normFn = extractFn(apiSrc, '_kwNormPushTo')
check('A0 取到 _kwNormPushTo 整段（提取失败 ⇒ 后续断言全跳过 ⇒ 假绿）',
  normFn.length > 80, 'len=' + normFn.length)

// 反例：把归一函数自身剔除后，源码里不得再有「两态三元」
const apiNoNorm = apiCode.replace(normFn, '')
const twoStateHits = (apiNoNorm.match(/pushTo\s*===\s*'c2c'\s*\?\s*'c2c'\s*:\s*\(?\s*KW_PUSH_DEFAULT/g) || []).length
check('A1 🚫 除 _kwNormPushTo 外不得再出现两态三元（加「频道」后漏改一处 ⇒ 静默降级成 group）',
  twoStateHits === 0, '命中 ' + twoStateHits + ' 处')

const normCalls = (apiCode.match(/_kwNormPushTo\(/g) || []).length
check('A2 _kwNormPushTo 调用点 ≥ 5（_kwDeco + config_get + config_set + _kwAdd + bot_add，漏一处即该入口不认频道）',
  normCalls >= 5, '次数=' + normCalls)

const cfgGetFn = extractFn(apiSrc, 'handleKeywordSubscribeConfigGet')
const cfgSetFn = extractFn(apiSrc, 'handleKeywordSubscribeConfigSet')
const scanFn = extractFn(apiSrc, 'handleKeywordSubscribeScan')
check('A3 三个入口的整段都取到（config_get / config_set / scan）',
  cfgGetFn.length > 300 && cfgSetFn.length > 500 && scanFn.length > 500,
  'len=' + [cfgGetFn.length, cfgSetFn.length, scanFn.length].join('/'))

check('A4 config_get 的 pushTargetType 由 pushTo **派生**（两字段各自归一 ⇒ 会出现「pushTo=group 但 pushTargetType=channel」的矛盾记录）',
  /pushTargetType:\s*pushTo\s*===\s*'channel'\s*\?\s*'channel'\s*:\s*'group'/.test(cfgGetFn))
check('A5 config_set 的 pushTargetType 同样由 pushTo 派生（不信调用方单独传）',
  /pushTargetType\s*=\s*pushTo\s*===\s*'channel'\s*\?\s*'channel'\s*:\s*'group'/.test(cfgSetFn))
check('A6 scan 下发的 config 同样派生（口径与 config_get 一致）',
  /pushTargetType:\s*cfgPushTo\s*===\s*'channel'\s*\?\s*'channel'\s*:\s*'group'/.test(scanFn))
check('A7 配置读取收敛到 _kwGetCfg 单一口径（三处各自写 where 必然漂移）',
  extractFn(apiSrc, '_kwGetCfg').length > 150 &&
  (apiCode.match(/_kwGetCfg\(/g) || []).length >= 3,
  '次数=' + (apiCode.match(/_kwGetCfg\(/g) || []).length)

/* ══════════════════════════════════════════════════════════════
 * B. config_set：「推到频道」必须有具体频道
 * ══════════════════════════════════════════════════════════════ */
section('=== B. 拒绝「选了频道却没选哪个频道」的静默死订阅 ===')
check('B1 🚨 pushTo=channel 且无 pushTargetId ⇒ 明确 fail 拒收（存下去＝启用着却永不推送，界面看不出来）',
  /pushTo\s*===\s*'channel'\s*&&\s*!pushTargetId/.test(cfgSetFn) &&
  /return fail\('默认推送方式选了「推到频道」，请先选择具体频道'/.test(cfgSetFn))
check('B2 拒收发生在**写库之前**（不能先落库再报错）',
  cfgSetFn.indexOf('请先选择具体频道') < cfgSetFn.indexOf('db.collection(COL_BOT_CONFIG)'),
  'fail@' + cfgSetFn.indexOf('请先选择具体频道') + ' write@' + cfgSetFn.indexOf('db.collection(COL_BOT_CONFIG)'))

/* ══════════════════════════════════════════════════════════════
 * C. bot_add 回退：全局配置真的被消费（vm 真跑）
 * ══════════════════════════════════════════════════════════════ */
section('=== C. 群成员自助订阅回退到全局配置（真跑 handleKeywordSubscribeBotAdd）===')
const botAddFn = extractFn(apiSrc, 'handleKeywordSubscribeBotAdd')
check('C0 取到 handleKeywordSubscribeBotAdd 整段', botAddFn.length > 600, 'len=' + botAddFn.length)
check('C0b bot_add 确实读了全局配置（不是只写注释）',
  /_kwGetCfg\(scope\.botAppId\)/.test(botAddFn))
check('C0c 未显式传 sources 时用全局配置（旧实现硬编码来源 ⇒ 小程序里「抓取来源」对自助订阅无效）',
  /hasSources\s*\?\s*rawSources\s*:\s*_kwNormSources\(cfg\.sources\)/.test(botAddFn))

const sandbox = { console }
sandbox.__cfg = {}
sandbox.__captured = null
try {
  vm.createContext(sandbox)
  vm.runInContext(
    'const KW_PUSH_DEFAULT = "group";\n' +
    'const KW_DEFAULT_SOURCES = ["sina_news", "baidu_news"];\n' +
    'const KW_SOURCES = ["sina_news", "weibo", "baidu_news", "zhihu"];\n' +
    'function fail (m, c) { return { ok: false, message: m, code: c } }\n' +
    'function ok (d, m) { return { ok: true, data: d, message: m } }\n' +
    'function _errStr (e) { return String((e && e.message) || e) }\n' +
    'async function _subScopeByBot () { return { botAppId: "BOT1" } }\n' +
    'async function _kwGetCfg () { return __cfg || {} }\n' +
    'async function _kwAdd (scope, p) { __captured = p; return { ok: true, data: { item: { pushTo: p.pushTo, channelId: p.channelId, sources: p.sources } } } }\n' +
    extractFn(apiSrc, '_kwNormSources') + '\n' +
    extractFn(apiSrc, '_kwNormPushTo') + '\n' +
    botAddFn + '\n' +
    'this.__add = handleKeywordSubscribeBotAdd;',
    sandbox, { timeout: 3000 })
} catch (e) {
  check('C1 提取并运行 bot_add 失败', false, String(e && e.message))
}
if (sandbox.__add) {
  const base = { groupId: 'G1', userOpenid: 'U1', userName: '小明', keywords: ['天气'] }
  const run = (ev) => sandbox.__add(Object.assign({}, base, ev)).then(() => sandbox.__captured)
  const cases = [
    // [用例名, 全局配置, 事件附加字段, 期望 pushTo, 期望 channelId]
    ['C2 未配（空配置）⇒ 回退 group（缺省不变，老机器人行为不动）',
      {}, {}, 'group', ''],
    ['C3 🚨 全局配「推到频道」⇒ 自助订阅真的推到该频道（旧实现恒为 group，配置形同虚设）',
      { pushTo: 'channel', pushTargetId: 'CH1' }, {}, 'channel', 'CH1'],
    ['C4 全局配「推到频道」但没记具体频道（旧/脏数据）⇒ 如实回落 group（绝不落「有 pushTo 无 channelId」的死订阅）',
      { pushTo: 'channel', pushTargetId: '' }, {}, 'group', ''],
    ['C5 全局配「私聊成员」⇒ 回退 c2c',
      { pushTo: 'c2c' }, {}, 'c2c', ''],
    ['C6 显式指定优先于全局配置（QQ 端将来支持「订阅 xx --频道」时走这条）',
      { pushTo: 'c2c' }, { pushTo: 'channel', channelId: 'CH9' }, 'channel', 'CH9'],
  ]
  const results = []
  ;(async () => {
    for (const [name, cfg, extra, wantPush, wantChan] of cases) {
      sandbox.__cfg = cfg
      sandbox.__captured = null
      const got = await run(extra)
      results.push([name, got && got.pushTo === wantPush && got.channelId === wantChan,
        'got=' + JSON.stringify(got && { pushTo: got.pushTo, channelId: got.channelId }) +
        ' want=' + JSON.stringify({ pushTo: wantPush, channelId: wantChan })])
    }
    // 来源回退（同一「全局配置要被消费」诉求的另一半）
    sandbox.__cfg = { pushTo: 'group', sources: ['zhihu'] }
    sandbox.__captured = null
    let got = await run({})
    results.push(['C7 未显式传来源 ⇒ 用全局配置的 sources（旧实现硬编码 ["weibo","baidu_news"]）',
      !!(got && Array.isArray(got.sources) && got.sources.length === 1 && got.sources[0] === 'zhihu'),
      'got=' + JSON.stringify(got && got.sources)])
    sandbox.__cfg = {}
    sandbox.__captured = null
    got = await run({})
    results.push(['C8 全局也没配来源 ⇒ 回落 KW_DEFAULT_SOURCES（不是空数组）',
      !!(got && Array.isArray(got.sources) && got.sources.indexOf('sina_news') >= 0),
      'got=' + JSON.stringify(got && got.sources)])
    sandbox.__cfg = {}
    sandbox.__captured = null
    got = await run({ sources: ['weibo'] })
    results.push(['C9 显式传来源 ⇒ 优先于全局配置',
      !!(got && got.sources.length === 1 && got.sources[0] === 'weibo'),
      'got=' + JSON.stringify(got && got.sources)])
    // 缺字段必须明确失败（不静默写坏数据）
    sandbox.__cfg = {}
    sandbox.__captured = null
    let r = await sandbox.__add({ userOpenid: 'U1', keywords: ['x'] })
    results.push(['C10 缺 groupId ⇒ fail（不落库）', r && r.ok === false && /缺少 groupId/.test(r.message || ''), JSON.stringify(r)])
    sandbox.__captured = null
    r = await sandbox.__add({ groupId: 'G1', keywords: ['x'] })
    results.push(['C11 缺 userOpenid ⇒ fail（不落库）', r && r.ok === false && /缺少 userOpenid/.test(r.message || ''), JSON.stringify(r)])

    for (const [name, okFlag, detail] of results) check(name, okFlag, detail)

    /* ══════════════════════════════════════════════════════════════
     * D. 本地 bot 命令：不硬编码，措辞如实
     * ══════════════════════════════════════════════════════════════ */
    section('=== D. 本地 bot 命令（sources/pushTo 交给云端回退 + 措辞如实）===')
    const cmdSeg = pySrc.slice(pySrc.indexOf('keyword_subscribe/bot_add'), pySrc.indexOf('@router.command("取消订阅"'))
    check('D0 取到 cmd_kw_subscribe 的 bot_add 调用段', cmdSeg.length > 300, 'len=' + cmdSeg.length)
    check('D1 🚫 不再硬编码 sources（硬编码会让小程序「抓取来源」对自助订阅无效，且写死的 weibo 实测已 302/432 不可用）',
      !/"sources"\s*:/.test(cmdSeg))
    check('D2 也不传 pushTo（由云端读全局配置回退，回退口径只在云端一处）',
      !/"pushTo"\s*:/.test(cmdSeg))
    check('D3 回复按实际目标分支措辞（channel / c2c / group 三支）',
      /push_to\s*==\s*"channel"/.test(cmdSeg) && /push_to\s*==\s*"c2c"/.test(cmdSeg) && /else:/.test(cmdSeg))
    check('D4 🚫 不再无条件写死「推送到本群（@你）」（用户改过默认值后就是撒谎）',
      !/每天将把相关新动态推送到本群（@你）。发送/.test(pySrc) &&
      /推送目标：/.test(cmdSeg))
    check('D5 目标取自云端真实返回值（item.pushTo），不是本地猜',
      /item\s*=\s*\(res\.get\("data"\)\s*or\s*\{\}\)\.get\("item"\)\s*or\s*\{\}/.test(cmdSeg))

    /* ══════════════════════════════════════════════════════════════
     * E. 小程序 keyword 页：三态 + 频道选择
     * ══════════════════════════════════════════════════════════════ */
    section('=== E. 小程序「关键词订阅」页（默认推送方式支持频道）===')
    check('E1 PUSH_TOS_CFG 含「推到频道」且三态与 PUSH_TOS 同序（group / channel / c2c）',
      /const PUSH_TOS_CFG = \[\s*\{ val: 'group'[^}]*\},\s*\{ val: 'channel'[^}]*\},\s*\{ val: 'c2c'[^}]*\},\s*\]/.test(kwSrc))
    check('E2 🚫 wxml 不再用「二态三元」映射下标（加一态后必然错位：选频道会显示成私聊）',
      !/config\.pushTo === 'c2c' \? 1 : 0/.test(kwWxml) &&
      /value="\{\{pushToCfgIndex\}\}"/.test(kwWxml) &&
      /pushTosCfg\[pushToCfgIndex\]\.label/.test(kwWxml))
    check('E3 wxml 有「默认频道」两级 picker（先频道 Guild、后子频道 Channel），且仅在 pushTo=channel 时出现',
      /wx:if="\{\{config\.pushTo === 'channel'\}\}"/.test(kwWxml) &&
      /bindchange="onCfgGuildChange"/.test(kwWxml) &&
      /bindchange="onCfgSubChange"/.test(kwWxml))
    check('E4 js 实现 onCfgGuildChange/onCfgSubChange（两级频道选择），且**不写**统一目标记忆（它是全局默认，不是用户在订阅中心选的目标）',
      /onCfgGuildChange\s*\(e\)/.test(kwSrc) && /onCfgSubChange\s*\(e\)/.test(kwSrc) &&
      !/onCfgGuildChange[\s\S]{0,500}setCurrentTarget/.test(kwSrc))
    check('E5 _applyInitTarget 的 channel 分支同时切 pushTo（否则「上面写着频道、下面默认还是推到群」口径打架）',
      /'config\.pushTo': 'channel'/.test(extractFn(kwSrc, '_applyInitTarget')))
    check('E6 loadConfig 三态归一含 channel（旧值只有 group|undefined）',
      /cfg\.pushTo === 'channel' \? 'channel' : 'group'/.test(extractFn(kwSrc, 'loadConfig')))
    check('E7 🚨 两级频道下标由 pushTargetId 反查（_syncConfigChannelView），且**在 config 与 channels 都就绪后**算（两者并行取回，早算会算到空列表）',
      /_syncConfigChannelView\s*\(\s*\)\s*\{/.test(kwSrc) &&
      /await Promise\.all\(\[this\.loadConfig\(\), this\.loadGroups\(\)\]\)[\s\S]{0,400}this\._syncConfigChannelView\(\)/.test(extractFn(kwSrc, 'loadAll')))
    check('E8 onPushToChange 选频道时预选首个可用频道（走 _applyChannelView 两级派生，避免存出「选了频道没选哪个」被云端拒收）',
      /if \(!this\.data\.config\.pushTargetId\)[\s\S]{0,260}_applyChannelView\('config'/.test(extractFn(kwSrc, 'onPushToChange')))
    check('E9 全局频道 picker 与新增表单 picker 用**不同**两级下标字段（configGuild*/configSub* vs addGuild*/addSub*，且 _applyChannelView 按 scope 分流，共用会互相覆盖选中项）',
      /configGuildIndex/.test(kwSrc) && /configSubIndex/.test(kwSrc) &&
      /addGuildIndex/.test(kwSrc) && /addSubIndex/.test(kwSrc) &&
      /_applyChannelView\(scope/.test(kwSrc))
    check('E10 三态下标统一由 cfgIdxOf 计算（不再各处写死 0/1/2）',
      /const cfgIdxOf = \(val\) =>/.test(kwSrc) &&
      (kwSrc.match(/cfgIdxOf\(/g) || []).length >= 2,
      '调用=' + (kwSrc.match(/cfgIdxOf\(/g) || []).length)

    /* ──────────────────────────────────────────────────────────────
     * E2x. 「推送目标」与「列表筛选」解耦（本页 UI 合理性升级）
     *   旧实现的病：一条订阅的**目标群**取自列表上方的「按群筛选」下拉框
     *   （submitAdd 里 `this.data.filterIndex >= 2 ? groups[filterIndex-2] : ''`）
     *   ⇒ ① 想加群订阅必须先切筛选，反直觉（筛选是「看」、目标是「推」）；
     *      ② 筛选停在「全部群」/「频道订阅」时**根本加不了**群订阅；
     *      ③ 频道模式下还留着「成员 OpenID」输入框（频道不 @ 人）。
     *   本组断言锁死解耦后的写法，防止被"顺手改回去"。
     * ────────────────────────────────────────────────────────────── */
    const submitFn = extractFn(kwSrc, 'submitAdd')
    check('E11 🚨 弹层内新增独立的「目标群」picker（目标由弹层决定，不再借用列表筛选）',
      /bindchange="onAddGroupChange"/.test(kwWxml) &&
      /range="\{\{targetGroupNames\}\}"/.test(kwWxml) &&
      /value="\{\{addGroupIndex\}\}"/.test(kwWxml) &&
      /onAddGroupChange\s*\(e\)/.test(kwSrc))
    check('E12 🚫 submitAdd 不再用列表 filterIndex 取目标群（旧写法 ⇒ 停在「全部群」就加不了群订阅）',
      submitFn.length > 500 &&
      !/filterIndex\s*>=\s*2\s*\?\s*\(\s*this\.data\.groups\[this\.data\.filterIndex\s*-\s*2\]/.test(submitFn) &&
      /const g = this\.data\.addGroupId/.test(submitFn))
    check('E13 列表控件更名「筛选查看」，且不再承担选目标职责（旧提示「请先在『按群筛选』选择目标群」让人无从下手）',
      !/按群筛选/.test(kwSrc) && !/按群筛选/.test(kwWxml) &&
      /筛选查看/.test(kwWxml) && !/请先在「按群筛选」选择目标群/.test(kwSrc))
    check('E14 弹层「推送方式」下标用 addPushToIdx（不再在 wxml 里写二态三元 0/1/2，加态必错位）',
      /addPushToIdx/.test(kwSrc) && /value="\{\{addPushToIdx\}\}"/.test(kwWxml) &&
      !/addPushTo === 'c2c' \? 2/.test(kwWxml))
    check('E15 频道模式不再出现「成员 OpenID」（频道不 @ 人，留着是误导字段）',
      /wx:elif="\{\{addPushTo === 'group'\}\}"/.test(kwWxml) &&
      !/推到群留空=群广播/.test(kwWxml))
    check('E16 提交时频道分支清空 userOpenid（否则编辑频道订阅会带上一条的成员字段）',
      /userOpenid:\s*pushTo\s*===\s*'channel'\s*\?\s*''\s*:\s*\(pushTo\s*===\s*'c2c'\s*\?\s*openid\s*:\s*this\.data\.addUserOpenid\.trim\(\)\)/.test(submitFn))
    check('E17 🚫 弹层内的目标选择**不写**「统一目标记忆」（那条记忆属于订阅中心，本页只读不写）',
      /onAddGroupChange[\s\S]{0,400}setCurrentTarget/.test(kwSrc) === false &&
      /_groupIdx\s*\(id\)\s*\{/.test(kwSrc))

    /* ══════════════════════════════════════════════════════════════
     * G. 前端真跑（三态切换的**行为**：正则只能锁写法，锁不住结果）
     * ══════════════════════════════════════════════════════════════ */
    section('=== G. 前端真跑（选频道 ⇒ pushTo / pushTargetId 真的对）===')
    let kwPage = null, kwSb = null
    {
      const sb = { console }
      sb.__cfgRes = { ok: true, data: { config: {} } }
      sb.Page = (o) => { sb.__p = o }
      // require 桩：真跑目标是「三态切换」这一组方法（只依赖 this.data / this.setData），
      // 不触碰 loadGroups，故模块桩给最小可用形状即可。
      sb.require = (p) => (/utils\/api/.test(p)
        ? {
            subscribe: {
              keywordConfigGet: async () => sb.__cfgRes,
              keywordConfigSet: async () => ({ ok: true }),
              // 提交链路（G8~G13）要真跑 submitAdd ⇒ 必须能捕获落库参数
              keywordAdd: async (pp) => { sb.__added = pp; return { ok: true } },
              keywordUpdate: async (pp) => { sb.__updated = pp; return { ok: true } },
              keywordList: async () => ({ ok: true, data: { list: [] } }),
              keywordRemove: async () => ({ ok: true }),
              keywordTestPush: async () => ({ ok: true }),
            },
            group: {}, channel: {}, task: {},
          }
        : (function () {
            // 关键词订阅页已从单一真源 miniprogram/pages/subscribe/keyword/index/keyword-sources.js
            // 派生 ALL_SOURCES，vm 真跑时这里把真实模块喂给它（否则 const { KW_SOURCES } = require(...) 解构出 undefined ⇒ G0 抛错）
            if (/keyword-sources/.test(p)) {
              try { return require(P('miniprogram', 'pages', 'subscribe', 'keyword', 'index', 'keyword-sources.js')) } catch (e) { return {} }
            }
            // ⚠️ 频道两级（Guild→子频道）走 targets.js 单一实现：vm 真跑必须喂真实模块，
            //    否则 require('../../utils/targets') 解构出的 channelPickerView 为 undefined ⇒
            //    _applyChannelView 调用时 TypeError（G1 崩溃根因）。真实模块可在 node 直接 require
            //    （已验证不触发其内部的 API 调用，纯函数 channelPickerView/groupChannelsByGuild 可用）。
            if (/utils\/targets/.test(p)) {
              // ⚠️ 频道两级（Guild→子频道）走 targets.js 单一实现：vm 真跑必须喂真实模块，
              //    否则 require('../../utils/targets') 解构出的 channelPickerView 为 undefined ⇒
              //    _applyChannelView 调用时 TypeError（G1 崩溃根因）。真实纯函数 channelPickerView /
              //    groupChannelsByGuild / channelGroupsForSel 在本守卫里正是要锁死的对象。
              //    但 loadPushTargets / loadC2C 这两个**网络加载器**仍用桩替换（G25 依赖
              //    sb.__c2cUsers、且 vm 里没有真实 API.group.list），与重构前守卫行为一致。
              try {
                const real = require(P('miniprogram', 'pages', 'subscribe', 'utils', 'targets.js'))
                return Object.assign({}, real, {
                  loadPushTargets: async () => ({ groups: [], channels: [], groupError: '' }),
                  loadC2C: async () => sb.__c2cUsers || [],
                })
              } catch (e) { return { channelPickerView: () => null } }
            }
            return { loadPushTargets: async () => ({ groups: [], channels: [], groupError: '' }), loadC2C: async () => sb.__c2cUsers || [] }
          })())
      sb.__toasts = []
      sb.wx = {
        showToast (o) { sb.__toasts.push((o && o.title) || '') },
        showModal () {}, showLoading () {}, hideLoading () {},
        getStorageSync () { return '' }, setStorageSync () {},
      }
      try {
        vm.createContext(sb)
        vm.runInContext(kwSrc, sb, { timeout: 3000 })
      } catch (e) { check('G0 加载 keyword 页失败', false, String(e && e.message)) }
      kwSb = sb
      if (sb.__p) {
        const inst = Object.assign({}, sb.__p)
        inst.data = JSON.parse(JSON.stringify(sb.__p.data))
        // 迷你 setData：必须支持 'a.b.c' 路径（与小程序同语义），否则真跑直接 TypeError
        inst.setData = function (patch, cb) {
          Object.keys(patch || {}).forEach((k) => {
            const parts = k.split('.')
            let o = inst.data
            for (let i = 0; i < parts.length - 1; i++) { if (!o[parts[i]]) o[parts[i]] = {}; o = o[parts[i]] }
            o[parts[parts.length - 1]] = patch[k]
          })
          if (typeof cb === 'function') cb()
        }
        kwPage = inst
      }
    }
    if (!kwPage) {
      check('G1 取到 keyword 页实例', false, 'Page 未被调用或方法不可枚举')
    } else {
      // 两级频道测试集：单个 Guild（gA）下挂两个子频道（CH-A 综合 / CH-B 论坛）。
      // 用 gA 单 Guild 可同时验证 autoSoleGuild（不自动选 Guild，因为显式给了 gA）与 autoFirst（自动带首个子频道）。
      kwPage.data.channels = [
        { id: 'CH-A', guildId: 'gA', guildName: '频道A', name: '综合' },
        { id: 'CH-B', guildId: 'gA', guildName: '频道A', name: '论坛' },
      ]

      kwPage.onPushToChange({ detail: { value: 1 } })
      check('G1 真跑：选「推到频道」⇒ pushTo / pushTargetType 同步 + 两级预选首个频道（gA / CH-A）',
        kwPage.data.config.pushTo === 'channel' && kwPage.data.config.pushTargetType === 'channel' &&
        kwPage.data.pushToCfgIndex === 1 && kwPage.data.config.pushTargetId === 'CH-A' &&
        kwPage.data.configGuildId === 'gA' && kwPage.data.configGuildIndex === 1 && kwPage.data.configSubIndex === 1,
        JSON.stringify({ p: kwPage.data.config.pushTo, tid: kwPage.data.config.pushTargetId, gid: kwPage.data.configGuildId, gi: kwPage.data.configGuildIndex, si: kwPage.data.configSubIndex, idx: kwPage.data.pushToCfgIndex }))

      // G3 紧跟 G1（同在频道模式）：切换具体子频道 ⇒ pushTargetId 换成 CH-B，两级联动不丢类型
      kwPage.onCfgSubChange({ detail: { value: 2 } })
      check('G3 真跑：选具体子频道 ⇒ pushTargetId 换成该频道，pushTo 仍属 channel（两级联动不丢类型）',
        kwPage.data.config.pushTargetId === 'CH-B' && kwPage.data.configSubIndex === 2 &&
        kwPage.data.config.pushTo === 'channel' && kwPage.data.configGuildId === 'gA',
        JSON.stringify({ tid: kwPage.data.config.pushTargetId, si: kwPage.data.configSubIndex, p: kwPage.data.config.pushTo }))

      kwPage.onPushToChange({ detail: { value: 2 } })
      check('G2 真跑：切「私聊成员」⇒ pushTargetType 归位 group（不残留 channel）',
        kwPage.data.config.pushTo === 'c2c' && kwPage.data.config.pushTargetType === 'group' &&
        kwPage.data.pushToCfgIndex === 2,
        JSON.stringify({ p: kwPage.data.config.pushTo, t: kwPage.data.config.pushTargetType }))

      kwPage._initTarget = { type: 'channel', id: 'CH-B', label: '频道B' }
      kwPage._applyInitTarget()
      check('G4 真跑：统一目标是频道 ⇒ 默认推送方式同步切频道并选中该频道（两级下标齐整，不出现口径打架）',
        kwPage.data.config.pushTo === 'channel' && kwPage.data.config.pushTargetId === 'CH-B' &&
        kwPage.data.configGuildId === 'gA' && kwPage.data.configGuildIndex === 1 && kwPage.data.configSubIndex === 2 &&
        kwPage.data.pushToCfgIndex === 1,
        JSON.stringify({ p: kwPage.data.config.pushTo, tid: kwPage.data.config.pushTargetId, gi: kwPage.data.configGuildIndex, si: kwPage.data.configSubIndex }))

      kwSb.__cfgRes = { ok: true, data: { config: { enabled: true, sources: ['sina_news'], maxItems: 5, pushTo: 'channel', pushTargetType: 'channel', pushTargetId: 'CH-B' } } }
      await kwPage.loadConfig()
      check('G5 真跑：读回 pushTo=channel ⇒ picker 下标落在「推到频道」（旧二态三元在此会显示成「私聊成员」）',
        kwPage.data.config.pushTo === 'channel' && kwPage.data.pushToCfgIndex === 1,
        'idx=' + kwPage.data.pushToCfgIndex)

      // G6 旧数据（只有 group / undefined）不得被误判成频道
      kwSb.__cfgRes = { ok: true, data: { config: { pushTo: undefined, pushTargetType: 'channel', pushTargetId: 'CH-Stale' } } }
      await kwPage.loadConfig()
      check('G6 真跑：旧配置 pushTo 缺省 ⇒ 落 group 且下标=0（不因残留 pushTargetType=channel 被误显示成频道）',
        kwPage.data.config.pushTo === 'group' && kwPage.data.pushToCfgIndex === 0,
        JSON.stringify({ p: kwPage.data.config.pushTo, idx: kwPage.data.pushToCfgIndex }))

      /* ── G7~G13：推送目标与列表筛选解耦（**行为**真跑，正则锁不住结果） ── */
      kwPage.data.groups = [{ id: 'G1', name: '群一' }, { id: 'G2', name: '群二' }]
      kwPage.data.targetGroupNames = ['请选择目标群', '群一', '群二']

      kwPage.onAddGroupChange({ detail: { value: 2 } })
      check('G7 真跑：弹层里选目标群 ⇒ addGroupId 落在该群（下标 2 ⇒ groups[1]）',
        kwPage.data.addGroupId === 'G2' && kwPage.data.addGroupIndex === 2,
        JSON.stringify({ g: kwPage.data.addGroupId, i: kwPage.data.addGroupIndex }))

      // 造「旧实现必然失败」的场景：列表筛选停在「全部群」(filterIndex=0)
      kwPage.data.filterIndex = 0
      kwPage.data.addPushTo = 'group'
      kwPage.data.addGroupId = 'G1'
      kwPage.data.addGroupIndex = 1
      kwPage.data.addUserOpenid = ''
      kwPage.data.addKeywords = '天气'
      kwPage.data.addSources = ['sina_news']
      kwPage.data.addStyle = 'list'
      kwPage.data.editingId = ''
      kwPage.data.saving = false
      kwSb.__added = null
      await kwPage.submitAdd()
      check('G8 🚨 真跑：筛选停在「全部群」也能加群订阅 —— 目标取 addGroupId（旧实现此处弹「请先在按群筛选选目标群」被卡死）',
        !!(kwSb.__added && kwSb.__added.groupOpenid === 'G1' && kwSb.__added.pushTo === 'group' && kwSb.__added.userOpenid === ''),
        JSON.stringify(kwSb.__added && { g: kwSb.__added.groupOpenid, p: kwSb.__added.pushTo, u: kwSb.__added.userOpenid }))

      kwPage.data.addGroupId = ''
      kwPage.data.addGroupIndex = 0
      kwSb.__added = null
      await kwPage.submitAdd()
      check('G9 真跑：没选目标群 ⇒ 明确拒收、不落库（不静默写坏数据）',
        kwSb.__added === null, 'added=' + JSON.stringify(kwSb.__added))

      kwPage.data.addPushTo = 'channel'
      kwPage.data.addChannelId = 'CH-A'
      kwPage.data.addUserOpenid = 'U9'
      kwPage.data.addGroupId = 'G1'
      kwSb.__added = null
      await kwPage.submitAdd()
      check('G10 真跑：频道订阅 ⇒ groupOpenid / userOpenid 一并清空（频道不归属群、不 @ 人）',
        !!(kwSb.__added && kwSb.__added.groupOpenid === '' && kwSb.__added.userOpenid === '' && kwSb.__added.channelId === 'CH-A'),
        JSON.stringify(kwSb.__added && { g: kwSb.__added.groupOpenid, u: kwSb.__added.userOpenid, c: kwSb.__added.channelId }))

      kwPage.data.filterIndex = 3
      kwPage._initTarget = null
      kwPage.showAdd()
      check('G11 真跑：打开弹层时预填「筛选查看」所在的具体群（省一次选择，但仍可改）',
        kwPage.data.showAdd === true && kwPage.data.addGroupId === 'G1' && kwPage.data.addGroupIndex === 1,
        JSON.stringify({ g: kwPage.data.addGroupId, i: kwPage.data.addGroupIndex }))

      kwPage.data.filterIndex = 0
      kwPage._initTarget = { type: 'channel', id: 'CH-A', label: '频道A' }
      kwPage.showAdd()
      check('G12 真跑：订阅中心带来的统一目标是频道 ⇒ 弹层预选「推到频道」并两级选中该频道（gA / CH-A）',
        kwPage.data.addPushTo === 'channel' && kwPage.data.addPushToIdx === 1 &&
        kwPage.data.addChannelId === 'CH-A' && kwPage.data.addGuildId === 'gA' &&
        kwPage.data.addGuildIndex === 1 && kwPage.data.addSubIndex === 1,
        JSON.stringify({ p: kwPage.data.addPushTo, cid: kwPage.data.addChannelId, gid: kwPage.data.addGuildId, gi: kwPage.data.addGuildIndex, si: kwPage.data.addSubIndex }))
      kwPage._initTarget = null

      kwPage.data.subs = [{ _id: 'S1', pushTo: 'group', groupOpenid: 'G2', userOpenid: 'U1', userName: '小明', keywords: ['天气'], sources: ['sina_news'], style: 'list' }]
      kwPage.editSub({ currentTarget: { dataset: { id: 'S1' } } })
      check('G13 真跑：编辑群订阅 ⇒ 弹层目标群回填**原群**（不回填就会一保存就换了群）',
        kwPage.data.editingId === 'S1' && kwPage.data.addGroupId === 'G2' && kwPage.data.addGroupIndex === 2,
        JSON.stringify({ id: kwPage.data.editingId, g: kwPage.data.addGroupId, i: kwPage.data.addGroupIndex }))

      // ── 全局配置下拉折叠（本次升级行为） ──
      check('G14 真跑：configOpen 默认 false（打开小程序默认收起，订阅者列表直接落首屏）',
        kwPage.data.configOpen === false,
        'open=' + kwPage.data.configOpen)
      const _beforeOpen = kwPage.data.configOpen
      kwPage.toggleConfig()
      check('G15 真跑：toggleConfig 翻转 configOpen（点标题行展开 / 收起）',
        kwPage.data.configOpen === !_beforeOpen,
        'open=' + kwPage.data.configOpen)
      check('G16 真跑：loadConfig 后折叠头摘要可读（「已开启/关闭 · 每天 HH:MM」）',
        /^已(开启|关闭) · /.test(kwPage.data.configSummary || ''),
        'summary=' + kwPage.data.configSummary)

      /* ──────────────────────────────────────────────────────────────
       * G17~G23. 「筛选查看」四个档位的语义（真跑 _rebuildSubs）
       *   本次修的 bug：档位「某个群」把**全部频道订阅**也 concat 进来了
       *   （旧代码理由「频道不丢」）⇒ 选一个具体群时，列表里仍杵着一条不归属任何群的
       *   频道订阅，与档位「全部订阅」看到的一模一样 = 用户视角「筛选有误 / 筛选没生效」。
       *   线上实测形状：1 条群广播（花园小助手测试群）+ 1 条频道订阅（视频号生活圈/帖子广场）。
       *   档位：0 全部订阅 / 1 📡 频道订阅 / 2 💬 私聊订阅 / 3.. 具体群。
       * ────────────────────────────────────────────────────────────── */
      kwPage.data.groups = [{ id: 'G1', name: '群一' }, { id: 'G2', name: '群二' }]
      kwPage._rawSubs = [
        { _id: 'K1', pushTo: 'group', groupOpenid: 'G1', keywords: ['甲'], sources: ['sina_news'], style: 'list' },
        { _id: 'K2', pushTo: 'group', groupOpenid: 'G2', keywords: ['乙'], sources: ['sina_news'], style: 'list' },
        { _id: 'K3', pushTo: 'channel', channelId: 'CH-A', groupOpenid: '', keywords: ['丙'], sources: ['sina_news'], style: 'list' },
        { _id: 'K4', pushTo: 'c2c', c2cAll: false, userOpenid: 'U1', userName: '小明', keywords: ['丁'], sources: ['sina_news'], style: 'list' },
      ]
      const subIds = () => (kwPage.data.subs || []).map(s => s._id).join(',')

      kwPage.data.filterIndex = 0
      kwPage._rebuildSubs()
      check('G17 真跑：档位「全部订阅」⇒ 群订阅 + 私聊订阅 + 频道订阅全在，且频道置底',
        subIds() === 'K1,K2,K4,K3' && kwPage.data.total === 4, 'got=' + subIds())

      kwPage.data.filterIndex = 2   // 💬 私聊订阅
      kwPage._rebuildSubs()
      check('G17b 真跑：档位「💬 私聊订阅」⇒ **只**显示私聊订阅（单成员 + 全部用户），不掺群/频道',
        subIds() === 'K4' && kwPage.data.total === 1, 'got=' + subIds())

      kwPage.data.filterIndex = 3   // 群一
      kwPage._rebuildSubs()
      check('G18 🚨 真跑：档位「某个群」⇒ **只**显示该群订阅，不掺频道订阅、也不掺私聊订阅（旧实现 concat 全部频道订阅 ⇒ 与「全部订阅」档一模一样，筛选看着没生效）',
        subIds() === 'K1' && kwPage.data.total === 1, 'got=' + subIds())

      kwPage.data.filterIndex = 4   // 群二
      kwPage._rebuildSubs()
      check('G19 真跑：换一个具体群 ⇒ 只出该群的订阅（排除「恰好只剩一条」的假通过）',
        subIds() === 'K2', 'got=' + subIds())

      kwPage.data.filterIndex = 1
      kwPage._rebuildSubs()
      check('G20 真跑：档位「📡 频道订阅」⇒ 仅频道订阅',
        subIds() === 'K3', 'got=' + subIds())

      kwPage.data.filterIndex = 0
      kwPage._rebuildSubs()

      check('G21 档位清单含「💬 私聊订阅」独立档（首档「全部订阅」、次档「📡 频道订阅」、第三档「💬 私聊订阅」）',
        /groupNames:\s*\['全部订阅',\s*'📡 频道订阅',\s*'💬 私聊订阅'\]/.test(kwSrc) &&
        /const names = \['全部订阅',\s*'📡 频道订阅',\s*'💬 私聊订阅'\]/.test(kwSrc))
      check('G22 切档位走本地重建（不依赖网络 ⇒ 弱网下不再出现「下拉换了、列表没变」的假故障）',
        /onFilterGroupChange\s*\(e\)\s*\{[\s\S]{0,400}this\._rebuildSubs\(\)/.test(kwSrc) &&
        /if \(this\._rawSubs\) this\._rebuildSubs\(\)/.test(kwSrc))
      const rebuildFn = extractFn(kwSrc, '_rebuildSubs')
      const concatHits = (rebuildFn.match(/\.concat\(chanSubs\)/g) || []).length
      check('G23 🚫 _rebuildSubs 里 .concat(chanSubs) 只允许出现在「全部订阅」档一处（每档都塞一遍 ⇒ 筛选失效的旧病复辟）',
        rebuildFn.length > 200 && concatHits === 1, 'len=' + rebuildFn.length + ' concat=' + concatHits)

      /* ──────────────────────────────────────────────────────────────
       * G24~G33. 私聊对象选择器（最近用户 / 全部用户 / 手动输入）
       *   本次改造：私聊订阅不再手填 OpenID（用户拿不到），改为「最近私聊用户」选择器
       *   （同源 loadC2C），并新增「全部用户」（一条订阅覆盖所有人，云端动态展开）。
       * ────────────────────────────────────────────────────────────── */
      check('G24b 静态：wxml 私聊对象 picker 绑定 onAddC2cChange + c2cNames，且 js 实现两个 handler',
        /bindchange="onAddC2cChange"/.test(kwWxml) &&
        /range="\{\{c2cNames\}\}"/.test(kwWxml) &&
        /onAddC2cChange\s*\(e\)/.test(kwSrc) &&
        /onAddC2cManualInput\s*\(e\)/.test(kwSrc) &&
        /_syncC2cFlags\s*\(\s*\)\s*\{/.test(kwSrc))

      // G24 buildC2COptions 纯函数真跑：最近用户在前，「全部用户」「手动输入」在尾部，且「全部用户」非首位
      let buildOk = false, buildErr = ''
      try {
        const sb2 = { console }
        vm.createContext(sb2)
        const prefix = 'const C2C_ALL_KEY="__all__";const C2C_MANUAL_KEY="__manual__";const C2C_ALL_LABEL="全部用户";const C2C_MANUAL_LABEL="手动输入";'
        vm.runInContext(prefix + extractFn(kwSrc, 'tail4') + '\n' + extractFn(kwSrc, 'c2cRecency') + '\n' + extractFn(kwSrc, 'buildC2COptions') +
          '\n__r = buildC2COptions([{id:"111111",name:"甲",lastTime:Date.now()},{id:"222222",name:"乙",lastTime:0}]);',
          sb2, { timeout: 2000 })
        const opts = sb2.__r
        buildOk = Array.isArray(opts) && opts.length === 4 &&
          opts[0].key === '111111' && opts[0].openid === '111111' &&
          opts[opts.length - 2].key === '__all__' &&
          opts[opts.length - 1].key === '__manual__'
        buildErr = JSON.stringify((opts || []).map(o => o.key))
      } catch (e) { buildErr = String(e && e.message) }
      check('G24 真跑：buildC2COptions 顺序=最近用户→全部用户→手动输入，且「全部用户」非首位（防误选群发）',
        buildOk, buildErr)

      // G25 给 require 桩喂最近私聊用户，真跑 loadGroups ⇒ c2cUsers/c2cNames 被填充
      kwSb.__c2cUsers = [{ id: 'U-RECENT1', name: '张三', lastTime: Date.now() - 7200000 }, { id: 'U-RECENT2', name: '李四', lastTime: Date.now() - 86400000 }]
      kwPage.data.c2cUsers = []
      kwPage.data.c2cNames = ['✍️ 手动输入 OpenID']
      await kwPage.loadGroups()
      check('G25 真跑：loadGroups 调 loadC2C 填充私聊对象（最近用户在前，全部/手动在尾部）',
        kwPage.data.c2cUsers.length === 4 &&
        kwPage.data.c2cUsers[0].key === 'U-RECENT1' &&
        kwPage.data.c2cUsers[kwPage.data.c2cUsers.length - 2].key === '__all__' &&
        kwPage.data.c2cUsers[kwPage.data.c2cUsers.length - 1].key === '__manual__',
        JSON.stringify(kwPage.data.c2cUsers.map(o => o.key)))

      // G26 showAdd 有最近用户时默认选中第一个具体用户（非「全部用户」）
      kwPage.data.filterIndex = 0
      kwPage._initTarget = null
      kwPage.showAdd()
      check('G26 真跑：有最近用户时打开弹层默认选第一个具体用户（非「全部用户」兜底）',
        kwPage.data.addPushTo === 'group' && kwPage.data.c2cIndex === 0 && kwPage.data.addC2cIsAll === false && kwPage.data.addC2cIsManual === false,
        JSON.stringify({ idx: kwPage.data.c2cIndex, all: kwPage.data.addC2cIsAll, manual: kwPage.data.addC2cIsManual }))

      // 切到私聊并选「全部用户」
      kwPage.data.addPushTo = 'c2c'
      const allIdx = kwPage.data.c2cUsers.findIndex(u => u.key === '__all__')
      kwPage.onAddC2cChange({ detail: { value: allIdx } })
      check('G27 真跑：选「全部用户」⇒ addC2cAll/addC2cIsAll=true，且手动输入被隐藏',
        kwPage.data.c2cIndex === allIdx && kwPage.data.addC2cAll === true && kwPage.data.addC2cIsAll === true && kwPage.data.addC2cIsManual === false,
        JSON.stringify({ idx: kwPage.data.c2cIndex, all: kwPage.data.addC2cAll, manual: kwPage.data.addC2cIsManual }))

      // G28 提交「全部用户」⇒ 云端收到 c2cAll:true 且 userOpenid 清空
      kwPage.data.addGroupId = 'G1'
      kwPage.data.addGroupIndex = 1
      kwPage.data.addKeywords = '天气'
      kwPage.data.addSources = ['sina_news']
      kwPage.data.addStyle = 'list'
      kwPage.data.editingId = ''
      kwPage.data.saving = false
      kwSb.__added = null
      await kwPage.submitAdd()
      check('G28 🚨 真跑：提交「全部用户」⇒ 云端 c2cAll=true 且 userOpenid 清空（动态展开所有人）',
        !!(kwSb.__added && kwSb.__added.c2cAll === true && kwSb.__added.userOpenid === '' && kwSb.__added.pushTo === 'c2c'),
        JSON.stringify(kwSb.__added && { c2cAll: kwSb.__added.c2cAll, u: kwSb.__added.userOpenid, p: kwSb.__added.pushTo }))

      // G29 选「手动输入」并填 OpenID ⇒ 云端收到该 OpenID
      const manualIdx = kwPage.data.c2cUsers.findIndex(u => u.key === '__manual__')
      kwPage.onAddC2cChange({ detail: { value: manualIdx } })
      kwPage.data.addC2cManualOpenid = 'U-MANUAL-999'
      kwSb.__added = null
      await kwPage.submitAdd()
      check('G29 真跑：选「手动输入」填 OpenID ⇒ 云端 userOpenid 取该值、c2cAll=false',
        !!(kwSb.__added && kwSb.__added.userOpenid === 'U-MANUAL-999' && kwSb.__added.c2cAll === false),
        JSON.stringify(kwSb.__added && { u: kwSb.__added.userOpenid, c2cAll: kwSb.__added.c2cAll }))

      // G30 选具体最近用户 ⇒ userOpenid 取该用户 id
      kwPage.onAddC2cChange({ detail: { value: 0 } })
      kwSb.__added = null
      await kwPage.submitAdd()
      check('G30 真跑：选具体最近用户 ⇒ 云端 userOpenid 取该用户 id、c2cAll=false',
        !!(kwSb.__added && kwSb.__added.userOpenid === 'U-RECENT1' && kwSb.__added.c2cAll === false),
        JSON.stringify(kwSb.__added && { u: kwSb.__added.userOpenid, c2cAll: kwSb.__added.c2cAll }))

      // G31 editSub 回填 c2cAll 订阅 ⇒ 弹层定位「全部用户」且标志位正确
      kwPage.data.subs = [{ _id: 'S-ALL', pushTo: 'c2c', c2cAll: true, userOpenid: '', userName: '广播', keywords: ['天气'], sources: ['sina_news'], style: 'list' }]
      kwPage.editSub({ currentTarget: { dataset: { id: 'S-ALL' } } })
      const allIdx2 = kwPage.data.c2cUsers.findIndex(u => u.key === '__all__')
      check('G31 真跑：编辑「全部用户」订阅 ⇒ 弹层定位到「全部用户」且 addC2cAll=true',
        kwPage.data.editingId === 'S-ALL' && kwPage.data.c2cIndex === allIdx2 && kwPage.data.addC2cAll === true && kwPage.data.addC2cIsAll === true,
        JSON.stringify({ id: kwPage.data.editingId, idx: kwPage.data.c2cIndex, all: kwPage.data.addC2cAll }))

      // G32 editSub 回填具体 c2c 用户 ⇒ 定位到该用户（非手动输入兜底）
      kwPage.data.subs = [{ _id: 'S-U1', pushTo: 'c2c', c2cAll: false, userOpenid: 'U-RECENT2', userName: '李四', keywords: ['天气'], sources: ['sina_news'], style: 'list' }]
      kwPage.editSub({ currentTarget: { dataset: { id: 'S-U1' } } })
      check('G32 真跑：编辑具体用户 c2c 订阅 ⇒ 弹层定位到该用户（非手动输入兜底）',
        kwPage.data.editingId === 'S-U1' && kwPage.data.c2cIndex === 1 && kwPage.data.addC2cIsManual === false && kwPage.data.addC2cManualOpenid === '',
        JSON.stringify({ id: kwPage.data.editingId, idx: kwPage.data.c2cIndex, manual: kwPage.data.addC2cIsManual, mo: kwPage.data.addC2cManualOpenid }))

      // G33 _subView 显示「全部用户」
      const vAll = kwPage._subView({ pushTo: 'c2c', c2cAll: true, userName: '', keywords: ['x'], sources: ['sina_news'] })
      check('G33 真跑：_subView 对「全部用户」订阅显示「全部用户」文案（非「匿名成员」）',
        vAll.whoText === '全部用户' && vAll.pushToText === '私聊 · 全部用户' && vAll.targetText === '全部私聊用户',
        JSON.stringify({ who: vAll.whoText, pt: vAll.pushToText, tt: vAll.targetText }))

      /* ──────────────────────────────────────────────────────────────
       * G34~G40. 私聊**不需要目标群**（2026-10-10 用户诉求）
       *   病灶：弹层里「目标群」块用 `wx:else` 同时盖住 group / c2c ⇒ 选私聊也要求目标群；
       *        云端 _kwAdd 的 c2c 分支还硬要求 groupOpenid（`if (!c2cAll && !groupOpenid)`）
       *        ⇒ 想建私聊订阅，先得挑一个群，语义自相矛盾（私聊是定向发给某个 QQ 用户，与群无关）。
       *   本组锁死：前端不校验 / 不提交群、WXML 不渲染群字段、云端放宽且**去重键与群解耦**。
       * ────────────────────────────────────────────────────────────── */
      // G34 静态：WXML 里「目标群」块只属于 group 档（私聊档不得再出现目标群）
      check('G34 🚨 wxml：私聊档不再渲染「目标群」（目标群块收敛为 wx:elif addPushTo === \'group\'，旧 wx:else 已移除）',
        /<block wx:elif="\{\{addPushTo === 'group'\}\}">\s*<text class="form-label">目标群/.test(kwWxml) &&
        !/<block wx:else>\s*<text class="form-label">目标群/.test(kwWxml))

      // G35 真跑：私聊（具体用户）**不选目标群**也能提交成功，且 groupOpenid 归一为空
      kwPage.data.addPushTo = 'c2c'
      const recIdxNew = kwPage.data.c2cUsers.findIndex(u => u.key === 'U-RECENT1')
      kwPage.onAddC2cChange({ detail: { value: recIdxNew } })
      kwPage.data.addGroupId = ''          // 故意不清目标群 ⇒ 私聊也不该要它
      kwPage.data.addGroupIndex = 0
      kwPage.data.addUserOpenid = 'U-STALE-群字段'
      kwPage.data.addKeywords = '天气'
      kwPage.data.addSources = ['sina_news']
      kwPage.data.addStyle = 'list'
      kwPage.data.editingId = ''
      kwPage.data.saving = false
      kwSb.__added = null
      await kwPage.submitAdd()
      check('G35 🚨 真跑：私聊不选目标群也能提交（旧实现此处弹「请选择目标群」被卡死），且 groupOpenid 归一为空',
        !!(kwSb.__added && kwSb.__added.pushTo === 'c2c' && kwSb.__added.userOpenid === 'U-RECENT1' && kwSb.__added.groupOpenid === ''),
        JSON.stringify(kwSb.__added && { p: kwSb.__added.pushTo, u: kwSb.__added.userOpenid, g: kwSb.__added.groupOpenid }))

      // G36 真跑：私聊「全部用户」同样不要求目标群，groupOpenid / userOpenid 一并归一为空
      const allIdxNew = kwPage.data.c2cUsers.findIndex(u => u.key === '__all__')
      kwPage.onAddC2cChange({ detail: { value: allIdxNew } })
      kwPage.data.addGroupId = ''
      kwPage.data.addGroupIndex = 0
      kwSb.__added = null
      await kwPage.submitAdd()
      check('G36 真跑：私聊「全部用户」不选目标群也能提交，groupOpenid / userOpenid 一并归一为空',
        !!(kwSb.__added && kwSb.__added.c2cAll === true && kwSb.__added.groupOpenid === '' && kwSb.__added.userOpenid === ''),
        JSON.stringify(kwSb.__added && { all: kwSb.__added.c2cAll, g: kwSb.__added.groupOpenid, u: kwSb.__added.userOpenid }))

      // G37/G38 真跑：具体群档不掺私聊订阅（私聊不归属任何群）；「全部订阅」档仍能看到私聊
      kwPage.data.groups = [{ id: 'G1', name: '群一' }, { id: 'G2', name: '群二' }]
      kwPage._rawSubs = [
        { _id: 'P1', pushTo: 'group', groupOpenid: 'G1', keywords: ['甲'], sources: ['sina_news'], style: 'list' },
        { _id: 'P2', pushTo: 'c2c', groupOpenid: 'G1', userOpenid: 'U1', keywords: ['乙'], sources: ['sina_news'], style: 'list' },
        { _id: 'P3', pushTo: 'channel', channelId: 'CH-A', groupOpenid: '', keywords: ['丙'], sources: ['sina_news'], style: 'list' },
      ]
      const gSubIds = () => (kwPage.data.subs || []).map(s => s._id).join(',')
      kwPage.data.filterIndex = 3   // 具体群档（0全部/1频道/2私聊/3群一）
      kwPage._rebuildSubs()
      check('G37 🚨 真跑：具体群档只出该群的**群订阅**，私聊订阅（即便残留旧群 id）也不掺进来（私聊不归属群）',
        gSubIds() === 'P1', 'got=' + gSubIds())
      kwPage.data.filterIndex = 0
      kwPage._rebuildSubs()
      check('G38 真跑：「全部订阅」档仍含群 + 私聊 + 频道（私聊不因与群解耦而被藏起来）',
        gSubIds() === 'P1,P2,P3', 'got=' + gSubIds())

      // G39 云端 _kwAdd：c2c 分支不再要求 groupOpenid；私聊去重键与群解耦（pushTo + userOpenid）
      const kwAddFn = extractFn(apiCode, '_kwAdd')
      check('G39 🚨 云端 _kwAdd：c2c 分支不再要求 groupOpenid（旧 `!c2cAll && !groupOpenid` 已删），且私聊去重键与群解耦',
        kwAddFn.length > 800 &&
        /!c2cAll && !groupOpenid/.test(kwAddFn) === false &&
        /if \(pushTo === 'c2c'\) \{ groupOpenid = '' \}/.test(kwAddFn) &&
        /\{ pushTo: 'c2c', userOpenid: userOpenid \}/.test(kwAddFn),
        'len=' + kwAddFn.length)

      // G40 云端 _kwSendKwMsg：私聊出口只取 userOpenid（与群无关），防有人「顺手」把私聊改回依赖群
      const kwSendFn = extractFn(apiCode, '_kwSendKwMsg')
      check('G40 云端 _kwSendKwMsg 私聊出口取 userOpenid（不依赖 groupOpenid）',
        kwSendFn.length > 400 && /d\.pushTo === 'c2c' \? d\.userOpenid/.test(kwSendFn),
        'len=' + kwSendFn.length)

      /* ──────────────────────────────────────────────────────────────
       * G41~G42. 弹层「目标档」必须是**单条** if/elif 链（2026-10-10 用户诉求）
       *   病灶：channel→group 与 c2c→group 曾被拆成**两条平行 wx:if 链**，
       *         同名档位（addPushTo === 'group'）横跨两链，而「成员 OpenID（选填）」块
       *         挂到了 c2c 链的 wx:elif 上 ⇒ 档位与字段归属错位（语义上「群字段」被私聊档牵出）。
       *   收敛为一条链后：频道档→目标频道；私聊档→只有私聊对象；群档→目标群 + 成员 OpenID（选填）。
       * ────────────────────────────────────────────────────────────── */
      const c2cRegion = (kwWxml.split(/wx:elif="\{\{addPushTo === 'c2c'\}\}"/)[1] || '')
        .split(/wx:elif="\{\{addPushTo === 'group'\}\}"/)[0]
      const groupRegion = (kwWxml.split(/wx:elif="\{\{addPushTo === 'group'\}\}"/)[1] || '').split('</block>')[0]

      check('G41 🚨 wxml：弹层目标档收敛为**单条** if/elif 链（私聊/群块必须是 wx:elif，不得另起 wx:if —— 两条平行链 ⇒ 同名档位串台）',
        /<block wx:if="\{\{addPushTo === 'channel'\}\}">/.test(kwWxml) &&
        /<block wx:elif="\{\{addPushTo === 'c2c'\}\}">/.test(kwWxml) &&
        /<block wx:elif="\{\{addPushTo === 'group'\}\}">/.test(kwWxml) &&
        !/<block wx:if="\{\{addPushTo === 'c2c'\}\}">/.test(kwWxml) &&
        !/<block wx:if="\{\{addPushTo === 'group'\}\}">/.test(kwWxml))

      check('G42 🚨 wxml：「成员 OpenID（选填）」（群广播/@ 字段）只属于「推到群」档，私聊档绝不出现它、也不出现「目标群」',
        groupRegion.indexOf('目标群') >= 0 &&
        groupRegion.indexOf('成员 OpenID（选填）') >= 0 &&
        /addUserOpenid/.test(groupRegion) &&
        c2cRegion.length > 100 &&
        c2cRegion.indexOf('成员 OpenID') === -1 &&
        c2cRegion.indexOf('目标群') === -1,
        'group 段含选填字段=' + (groupRegion.indexOf('成员 OpenID（选填）') >= 0) +
        ' c2c 段含「成员 OpenID」=' + (c2cRegion.indexOf('成员 OpenID') >= 0) +
        ' c2c 段含「目标群」=' + (c2cRegion.indexOf('目标群') >= 0))
    }

    /* ══════════════════════════════════════════════════════════════
     * F. 本地 scheduler：真的能推到频道
     * ══════════════════════════════════════════════════════════════ */
    section('=== F. 本地 scheduler 分派（频道真发得出去）===')
    const deliverFn = extractPyFn(schSrc, '_deliver_one_sub')
    const chanFn = extractPyFn(schSrc, '_send_kw_channel')
    check('F0 取到 _deliver_one_sub 整段', deliverFn.length > 1500, 'len=' + deliverFn.length)
    check('F0b 取到 _send_kw_channel 整段（频道专用出口，抽取失效不得静默为真）',
      chanFn.length > 800, 'len=' + chanFn.length)
    check('F1 按 sub.pushTo 分派 channel / c2c / group 三支',
      /push_to\s*==\s*"c2c"/.test(deliverFn) && /push_to\s*==\s*"channel"/.test(deliverFn))
    // 🚨 频道发送已重构为独立方法 _send_kw_channel（不再内联在 _deliver_one_sub）：
    //   _deliver_one_sub 只负责「分派」，channel 分支改派 self._send_kw_channel；
    //   真正的 send_channel_message 在 _send_kw_channel 里。两断言分别锁「分派」与「出口」，
    //   缺一不可（少任一条 ⇒ 频道消息要么走错出口、要么根本没发）。
    check('F2 频道分支改派 _send_kw_channel（绝不复用群/c2c 出口）',
      /return await self\._send_kw_channel\(cid, msg\)/.test(deliverFn))
    check('F2b 频道专用出口 _send_kw_channel 走 send_channel_message',
      /bot_api\.send_channel_message\(cid/.test(chanFn))
    check('F3 缺 channelId 时 skip 并**写 warning**（静默跳过＝用户永远不知道没收到）',
      /pushTo=channel 但缺少 channelId/.test(deliverFn))
    // 频道降级链：publish_feed(markdown) → publish_feed(纯文本) → send_channel_message(文字兜底)，
    // 必须覆盖到 send_channel_message 这一环，否则频道消息在某步失败后整条丢。
    check('F4 频道降级链覆盖完整（publish_feed markdown → send_channel_message 兜底），不丢频道消息',
      /publish_feed\(cid, [^)]*markdown/.test(chanFn) &&
      (chanFn.match(/send_channel_message\(cid, content=/g) || []).length >= 1)
    check('F5 云端 scan 下发的 subs 带 channelId（漏了 ⇒ 本地拿到 pushTo=channel 却没目标，全 skip）',
      /channelId: d\.channelId/.test(scanFn))

    console.log('\n' + '─'.repeat(52))
    console.log('共 ' + (pass + fail) + ' 条断言，失败 ' + fail + ' 条')
    if (fail === 0) console.log('\u2705 全部 ' + pass + ' 项通过')
    process.exit(fail === 0 ? 0 : 1)
  })()
} else {
  console.log('\n' + '─'.repeat(52))
  console.log('共 ' + (pass + fail) + ' 条断言，失败 ' + fail + ' 条')
  process.exit(1)
}
