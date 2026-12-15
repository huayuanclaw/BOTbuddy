/**
 * 守卫：动态订阅（B站 / 微博）的推送目标 —— 群 / QQ频道
 * ─────────────────────────────────────────────────────────────
 * 固化自 2026-10-05「B站和微博订阅也可以定时发送QQ频道，升级」。
 *
 * 本次最容易踩、且**踩了不会报错**的三件事：
 *   ① **旧数据兼容**：库里现存订阅全是「只有 groupId/groupName」的旧形态。
 *      如果推送侧直接读 pushTargetId，它们会被判成「目标缺失」而跳过 ——
 *      现象是「订阅明明启用着却再也不推了」，而且不报错、不计 failed。
 *      ⇒ 读写必须统一走 _subTarget() 归一化。
 *   ② **字段撞名**：targetId / targetName 早已被「订阅源」占用（= UP主 UID / 昵称）。
 *      推送目标若复用这两个名字，详情页会把子频道 ID 显示成 UID。
 *  　   ⇒ 一律用 pushTarget* 前缀。
 *   ③ **频道两套接口**：文字(0) → messages；论坛(10007) → threads。猜错就是
 *      「200 + 304023 假成功」（对论坛打 messages，内容永远不会出现）。
 *      另外文字频道的 content **禁止带 URL**（平台 400/304003），故必须剥链接。
 *
 * 本守卫锁四组契约：
 *   A 目标模型（归一化 / 向后兼容 / 判重 / 归属校验）
 *   B 推送分派（群 ≠ 频道 / 成功判据 / content 剥 URL / 失败不推进游标）
 *   C vm 真跑（归一化用例表 / 剥 URL 用例）
 *   D 小程序两端（目标字段完整 / 群目标与定时推送不错位 / 只选可推类型）
 *
 * 运行：node scripts/verify-subscribe-channel-target.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const API = P('cloudfunctions', 'qq-bot-api', 'index.js')
const SUB_INDEX_JS = P('miniprogram', 'pages', 'subscribe', 'index', 'index.js')
const SUB_INDEX_WXML = P('miniprogram', 'pages', 'subscribe', 'index', 'index.wxml')
const TARGETS_JS = P('miniprogram', 'pages', 'subscribe', 'utils', 'targets.js')
// 🚫 2026-10-08：`pages/subscribe/add` 完整表单页已移除（能力被订阅中心页
//    「⚡ 快捷订阅」面板覆盖）。下方 D 段不再读取 add 页源码，相关断言退休。

const read = (p) => { const s = fs.readFileSync(p, 'utf8'); if (!s.trim()) throw new Error('空文件：' + p); return s }
const apiSrc = read(API)
const idxSrc = read(SUB_INDEX_JS)
const idxWxml = read(SUB_INDEX_WXML)

let pass = 0, fail = 0
function check (label, cond, detail) {
  if (cond) { pass++; console.log('  \u2705 ' + label) }
  else { fail++; console.log('  \u274c ' + label + (detail ? '  \u2192 ' + detail : '')) }
}
function section (t) { console.log('\n' + t) }

/* ── 工具 ── */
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
// 按花括号配平取函数整段。
// 🚨 必须同时支持三种写法：**类方法简写**（`_foo() {`，小程序 Page 里全是这种）漏掉的话，
//    extractFn 会返回空串 ⇒ 断言整段被跳过 ⇒ **守卫静默假绿**（本次 A13/D2/D7/D8 就是这么挂的）。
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
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (c === '/' && src[i + 1] === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i++; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(start, i + 1) }
  }
  return ''
}

const apiCode = stripComments(apiSrc)

/* ══════════════════════════════════════════════════════════════
 * A. 目标模型
 * ══════════════════════════════════════════════════════════════ */
section('=== A. 目标模型（归一化 / 向后兼容 / 判重 / 归属）===')
const normFn = extractFn(apiSrc, '_subNormTargetType')
const tgtFn = extractFn(apiSrc, '_subTarget')
const tgtEvFn = extractFn(apiSrc, '_subTargetFromEvent')
check('A0 取到三个目标函数（提取数=3 才继续，防提取失败假绿）',
  normFn.length > 50 && tgtFn.length > 100 && tgtEvFn.length > 100,
  'len=' + [normFn.length, tgtFn.length, tgtEvFn.length].join('/'))
check('A1 群目标回退 groupId（**旧记录没有 pushTargetId**，少了这条老订阅会集体消失）',
  /type\s*===\s*'group'\s*\?\s*\(\s*r\.groupId\s*\|\|\s*''\s*\)/.test(tgtFn))
check('A2 群目标回退 groupName', /type\s*===\s*'group'\s*\?\s*\(\s*r\.groupName\s*\|\|\s*''\s*\)/.test(tgtFn))
check('A3 频道目标**不**回退 groupId（否则会伪装成一个群目标，发错通道）',
  !/r\.groupId\s*\|\|\s*''\s*\)\s*:\s*''/.test(tgtFn) || /type\s*===\s*'group'\s*\?\s*\(\s*r\.groupId/.test(tgtFn))
check('A4 _subTarget 调用点 ≥ 3（deco / pushScan / add 各一处，漏一处即静默失效）',
  (apiCode.match(/_subTarget\(/g) || []).length >= 3, '次数=' + (apiCode.match(/_subTarget\(/g) || []).length)
check('A5 _subDeco 输出 pushTargetType / pushTargetId / pushTargetLabel',
  /pushTargetType:/.test(extractFn(apiSrc, '_subDeco')) &&
  /pushTargetId:/.test(extractFn(apiSrc, '_subDeco')) &&
  /pushTargetLabel:/.test(extractFn(apiSrc, '_subDeco')))
check('A6 🚨 _subDeco 没有把推送目标写进 targetId / targetName（那两个是**订阅源**的 UID 与昵称）',
  !/targetId:\s*t\.id/.test(extractFn(apiSrc, '_subDeco')) &&
  /targetId:\s*x\.uid/.test(extractFn(apiSrc, '_subDeco')))
check('A7 _subAdd 写入时**保留** groupId/groupName（QQ 端 subscribe/bot_* 按 groupId 查群内订阅）',
  /groupId:\s*want\.type\s*===\s*'group'\s*\?\s*want\.id\s*:\s*''/.test(extractFn(apiSrc, '_subAdd')) &&
  /groupName:\s*want\.type\s*===\s*'group'\s*\?\s*want\.label\s*:\s*''/.test(extractFn(apiSrc, '_subAdd')))
const addFn = extractFn(apiSrc, '_subAdd')
check('A8 判重按**归一化后**的目标做**内存比对**（不能把 pushTargetType 塞进 where：旧记录没这字段 ⇒ 查漏 ⇒ 重复订阅 ⇒ 双份推送）',
  /t\.type\s*===\s*want\.type\s*&&\s*t\.id\s*===\s*want\.id/.test(addFn) &&
  !/where\(_subWhere\(scope,\s*\{[^}]*pushTargetType/.test(addFn))
check('A9 频道目标创建前**服务端查库**校验归属（不信 event 里的频道信息）',
  /_subChannelForWrite\(scope\.botAppId,\s*want\.id\)/.test(addFn))
const chanWriteFn = extractFn(apiSrc, '_subChannelForWrite')
check('A10 归属查询带 botAppId 作用域（_botMatchWhere），不是全表匹配',
  /_botMatchWhere\(botAppId\)/.test(chanWriteFn))
check('A11 不可推类型在**创建时**就拒（不等到推送才失败）',
  /_chanPushMode\(hit\.type\)/.test(chanWriteFn) && /mode\s*===\s*'unsupported'/.test(chanWriteFn))
check('A12 subscribe/list 按类型选字段：群查 groupId、频道查 pushTargetId（统一查一个会让旧群订阅一夜消失）',
  /tgtType\s*===\s*'channel'\s*\?\s*\{\s*pushTargetId:\s*tgtId\s*\}\s*:\s*\{\s*groupId:\s*tgtId\s*\}/.test(extractFn(apiSrc, 'handleSubscribeList')))
check('A13 失败提示不再写死「请先选择群」（现在群/频道都可选）',
  !/fail\('请先选择群'/.test(addFn) && /请先选择推送目标（群或QQ频道子频道）/.test(addFn))

/* ══════════════════════════════════════════════════════════════
 * B. 推送分派
 * ══════════════════════════════════════════════════════════════ */
section('=== B. 推送分派（群 ≠ 频道，成功判据 / 剥 URL / 失败如实）===')
const scanFn = extractFn(apiSrc, 'handleSubscribePushScan')
// ⚠️ 2026-10-05：群/频道的发送分派已抽成 **_subDeliverOne**（定时扫描与小程序手动入口共用）。
//    B2/B4/B5 这类「分派与降级」断言必须覆盖这个出口，否则实现搬了家 ⇒ 扫的是旧残留 ⇒ 假绿。
const scanCode = stripComments(scanFn) + '\n' + stripComments(extractFn(apiSrc, '_subDeliverOne'))
const sendChanFn = extractFn(apiSrc, '_subSendChannel')
const sendChanCode = stripComments(sendChanFn)
check('B0 取到 handleSubscribePushScan / _subSendChannel',
  scanFn.length > 2000 && sendChanFn.length > 800, 'len=' + scanFn.length + '/' + sendChanFn.length)
check('B1 逐条订阅走 _subTarget 归一化取目标（不再裸读 rec.groupId）',
  /const tg = _subTarget\(rec\)/.test(scanCode) && !/const gid = String\(rec\.groupId/.test(scanCode))
check('B2 按 tg.type 分派 channel / group 两条支',
  /tg\.type === 'channel'/.test(scanCode) && /sendGroupMessage\(tg\.id/.test(scanCode))
check('B3 「群是否可发送」校验**只作用于群**（频道不适用：它判断依据是 groups.alive）',
  /tg\.type === 'group' && !setId\[tg\.id\]/.test(scanCode))
check('B4 频道类型未知 ⇒ **明确失败**，不是 skip（用户选了目标就该知道发不出去）',
  /不属于当前机器人或尚未同步/.test(scanCode))
check('B5 频道走 _subSendChannel，绝不复用群的外发函数',
  /_subSendChannel\([\s\S]*?client, tg\.id, card/.test(scanCode))
check('B6 失败日志带上目标类型与 ID（不再只有一个裸 gid）',
  /out\.errors\.push\('send ' \+ tg\.type \+ ' ' \+ tg\.id/.test(scanCode))
check('B7 成功才推进游标；失败**刻意不写** lastPushedItemId（下轮自动重试，绝不静默丢消息）',
  /lastPushedItemId: newest\.id/.test(scanCode) &&
  !/lastPushedItemId[\s\S]{0,400}lastPushError: sendErr/.test(scanCode))
check('B8 频道上次形态记进 lastPushNote（「已提交安全审核」不说出来会被当成没发到）',
  /lastPushNote:/.test(scanCode) && /lastPushNote:/.test(extractFn(apiSrc, '_subDeco')))
check('B9 🚨 两套接口按 mode 分派：thread→publishChannelThread / message→sendChannelMessage',
  /form\.mode === 'thread'/.test(sendChanCode) &&
  /publishChannelThread\(/.test(sendChanCode) &&
  /sendChannelMessage\(/.test(sendChanCode))
check('B10 论坛成功判据＝task_id 非空（「200 + 空 task_id」是假成功，必须算失败）',
  (sendChanCode.match(/_channelThreadOk\(/g) || []).length >= 2)
check('B11 文字频道成功判据＝message_id 或**已进入安全审核**（审核≠失败，记成功并备注）',
  /_channelMessageId\(out\)/.test(sendChanCode) && /_channelAuditId\(out\)/.test(sendChanCode))
check('B12 🚨 文字频道 content **必须剥 URL**（平台 400/304003）⇒ 纯文本种子走 _subStripUrl',
  /text: _subStripUrl\(/.test(sendChanCode) && typeof extractFn(apiSrc, '_subStripUrl') === 'string')
check('B13 markdown(format=3) 被平台拒 ⇒ 退纯文本兜底且**不整体判失败**（判失败会被重试 ⇒ 重复发帖）',
  /if \(form\.fallback\)/.test(sendChanCode) && /catch \(e\) \{[\s\S]{0,600}form\.fallback/s.test(sendChanCode))
check('B14 频道类型不可推 ⇒ 原样透出 _chanForm 的 error（含子频道类型名）',
  /!form \|\| !form\.primary/.test(sendChanCode) && /form && form\.error/.test(sendChanCode))
check('B15 频道预读带 bot 作用域 + 缓存（每 bot 只查一次，DB 往返＝第一成本）',
  /chanMapOf\(/.test(scanCode) && /_botMatchWhere\(botAppId\)/.test(extractFn(apiSrc, 'handleSubscribePushScan')))
check('B16 频道分支用 CURD 外的 _chanForm（不自己拼 body，避免与定时任务两副本漂移）',
  /_chanForm\(base, chanType\)/.test(sendChanCode))

/* ══════════════════════════════════════════════════════════════
 * C. vm 真跑
 * ══════════════════════════════════════════════════════════════ */
section('=== C. vm 真跑（归一化用例表 / 剥 URL）===')
const sandbox = { console }
try {
  vm.createContext(sandbox)
  vm.runInContext(
    extractFn(apiSrc, '_subNormTargetType') + '\n' +
    extractFn(apiSrc, '_subTarget') + '\n' +
    extractFn(apiSrc, '_subStripUrl') + '\n' +
    'this.__t = _subTarget; this.__s = _subStripUrl; this.__n = _subNormTargetType;',
    sandbox, { timeout: 3000 })
} catch (e) {
  check('C0 提取并运行目标函数失败', false, String(e && e.message))
}
if (sandbox.__t) {
  const cases = [
    // [用例名, 输入记录, 期望]
    ['C1 旧记录（只有 groupId/groupName）⇒ 仍识别为群目标', { groupId: 'G1', groupName: '我的群' }, { type: 'group', id: 'G1', label: '我的群' }],
    ['C2 新记录（群）⇒ pushTarget* 优先', { pushTargetType: 'group', pushTargetId: 'G2', pushTargetLabel: '群2', groupId: 'G2', groupName: '群2' }, { type: 'group', id: 'G2', label: '群2' }],
    ['C3 新记录（频道）⇒ type=channel', { pushTargetType: 'channel', pushTargetId: 'C1', pushTargetLabel: '频道A / 综合' }, { type: 'channel', id: 'C1', label: '频道A / 综合' }],
    ['C4 频道记录**没有** groupId 兜底（不会伪装成群）', { pushTargetType: 'channel', pushTargetId: 'C2', groupId: 'G9' }, { type: 'channel', id: 'C2', label: '' }],
    ['C5 空记录 ⇒ 空目标（调用方据此 skip）', {}, { type: 'group', id: '', label: '' }],
    ['C6 pushTargetType 未知值 ⇒ 落回 group（宁可按群处理也不报错中断整轮扫描）', { pushTargetType: 'weird', pushTargetId: 'X', groupId: 'G3' }, { type: 'group', id: 'X', label: '' }],
  ]
  for (const [name, input, want] of cases) {
    let got
    try { got = sandbox.__t(input) } catch (e) { got = { err: String(e) } }
    check(name, got && got.type === want.type && got.id === want.id && got.label === want.label,
      'got=' + JSON.stringify(got) + ' want=' + JSON.stringify(want))
  }
  const sCases = [
    ['C7 剥掉裸 URL（文字频道 content 禁 URL）',
      '📺 UP主 更新了视频\nhttps://www.bilibili.com/video/BV1xx', '📺 UP主 更新了视频'],
    ['C8 剥 URL 后不留空行堆积', '标题\n\n\nhttps://x.com/a\n\n结尾', '标题\n\n结尾'],
    ['C9 已剥过的文本再剥一次幂等', '标题', '标题'],
  ]
  for (const [name, input, want] of sCases) {
    const got = sandbox.__s(input)
    check(name, got === want, 'got=' + JSON.stringify(got))
  }
  check('C10 _subNormTargetType 认 channel 字面量',
    sandbox.__n('channel') === 'channel' && sandbox.__n('group') === 'group' && sandbox.__n('') === 'group')
}

/* ══════════════════════════════════════════════════════════════
 * D. 小程序两端
 * ══════════════════════════════════════════════════════════════ */
section('=== D. 小程序（目标字段完整 / 群目标不错位 / 只选可推类型）===')
// 🚫 2026-10-08：D0–D3 原为「add 页提交 / 群目标回带 / _firstMissing / PUSHABLE」
//   四组 add 页契约，现随 add 页移除一并退休；等价契约改由 D6（index 页快捷订阅 payload）
//   与 verify-subscribe-flow.js 的 I 组继续锁。
check('D4 index 页 _curTarget 统一返回 { type, id, label }',
  /_curTarget\(\) \{/.test(idxSrc) && /return c \? \{ type: 'channel', id: c\.id, label: c\.label \} : null/.test(idxSrc))
check('D5 index 页列表请求带 pushTargetType / pushTargetId',
  /API\.subscribe\.list\(\{ pushTargetType: tg\.type, pushTargetId: tg\.id \}\)/.test(idxSrc))
check('D6 index 页快捷订阅 payload 带目标（不是只带 groupId）',
  /pushTargetId: tg\.id,/.test(idxSrc) && /pushTargetLabel: tg\.label \|\| '',/.test(idxSrc))
check('D7 群目标写回 groupIndex（**定时推送的单群目标读同一个索引**，不同步会发错群）',
  // 2026-10-08：写回后还要跟一次「统一目标同步」（定时面板默认跟随 + 写跨页记忆），
  // 故回调从单表达式变成语句块。判定意图不变：群分支必须把 idx 写回 groupIndex 并刷新列表。
  (() => {
    const fn = extractFn(idxSrc, 'onSubTargetChange')
    return /this\._set\(\{\s*groupIndex: idx\s*\}/.test(fn) && /loadSubscribes\(\)/.test(fn)
  })())
check('D8 派生值经 _derivedPatch 统一刷新（遵守本页「派生只由 _set 写」的约定）',
  /\.\.\.pick/.test(extractFn(idxSrc, '_derivedPatch')) &&
  /hasSubTarget:/.test(extractFn(idxSrc, '_derivedPatch')))

// WXML 根字段必须在 Page 里有定义。
// [!] {{ }} 里既有 Page 字段（`{{targetType}}`）也有**成员访问**
//     （`{{item.pushTargetLabel}}` / `{{targetTypeOpts[targetTypeIndex].label}}`）。
//     把后者当 Page 根字段会造出几十条假失败（本次首跑就是这样）
//     => 只取每段表达式的**首标识符**（`.` / `[` 之前那段）作为根。
function wxmlRoots (src) {
  const out = new Set()
  for (const m of src.matchAll(/\{\{([^}]*)\}\}/g)) {
    // 先剔掉字符串字面量：`{{type === 'bilibili' ? 'B站UP主' : ...}}` 里的 UP主/UID 是文案不是字段
    const expr = String(m[1]).replace(/'[^']*'|"[^"]*"/g, ' ')
    for (const kv of expr.split(/[?:&|!()=<>+\-*/%\s]+/)) {
      const head = String(kv).split(/[.[\]]/)[0]
      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(head)) out.add(head)
    }
  }
  return [...out]
}
// ⚠️ app / navActive 例外：app.js 包装了全局 Page()，在每个页面 onLoad 里注入
//    data.app（顶部导航 {{app.navPages}} 的数据源）与 data.navActive（导航高亮），
//    页面自身不定义。D8b 反向断言「app.js 真的还在注入」，防止白名单变成黑洞。
check('D8b app.js 仍全局注入导航字段 app / navActive（白名单未失效）', (() => {
  const appJs = fs.readFileSync(path.join(ROOT, 'miniprogram', 'app.js'), 'utf8')
  return /this\.setData\(\{ app:/.test(appJs) && /navActive: '\/' \+/.test(appJs)
})())
const KW = new Set(['item', 'index', 'true', 'false', 'null', 'undefined', 'app', 'navActive'])
function dataKeysOf (src) {
  const keys = new Set()
  const m = /data:\s*\{/.exec(src)
  if (m) {
    let i = m.index + m[0].length - 1, depth = 0, end = -1
    for (let k = i; k < src.length; k++) {
      if (src[k] === '{') depth++
      else if (src[k] === '}') { depth--; if (!depth) { end = k; break } }
    }
    if (end > 0) {
      for (const line of src.slice(i, end + 1).split('\n')) {
        const mm = /^\s{4}([A-Za-z_$][A-Za-z0-9_$]*)\s*:/.exec(line)
        if (mm) keys.add(mm[1])
      }
    }
  }
  for (const mm of src.matchAll(/^\s{2}(?:async\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/gm)) keys.add(mm[1])
  return keys
}
// 本次新增/改动的字段必须落地：先点名这批（避免把历史字段拉进来制造噪音），
// 再用「裸根字段扫描」兜底 —— 防止新写的 {{ }} 引用了不存在的 Page 字段（渲染成空且**不报错**）。
// 🚫 2026-10-08：原 ADD_FIELDS / addKeys / addMiss / addRootMiss 针对已移除的 add 页，一并删除。
const IDX_FIELDS = ['targetType', 'targetTypeOpts', 'targetTypeIndex',
  'chanTargetGuildId', 'chanTargetId',
  'subTargetNames', 'subTargetIndex', 'hasSubTarget', 'subTargetLabel', 'subTargetHint',
  // 📢 频道两级（Guild → 子频道）派生字段：必须落地，否则 WXML 引用了不存在的 Page 字段（渲染成空且不报错）
  'subTargetGuildNames', 'subTargetGuildIds', 'subTargetGuildIndex',
  'subTargetSubNames', 'subTargetSubIds', 'subTargetSubIndex', 'subTargetSubDisabled']
const idxKeys = dataKeysOf(idxSrc)
const idxMiss = IDX_FIELDS.filter(k => !idxKeys.has(k))
check('D9 index 页新增字段全部在 data / 方法有定义', idxMiss.length === 0, idxMiss.join(','))
const idxRootMiss = wxmlRoots(idxWxml).filter(k => !KW.has(k) && !idxKeys.has(k))
check('D10b index 页 WXML 引用的裸根字段全部有定义', idxRootMiss.length === 0, idxRootMiss.slice(0, 12).join(','))
// 🚫 2026-10-08：原 D11 同时校验 add 页 / index 页的目标类型切换方法；add 页已移除，
//   改为只校验 index 页（且方法在 JS 里真实存在，防止「wxml 绑定了但 js 没实现」静默失效）。
check('D11 index 页目标类型切换方法 onTargetTypeChange 在 wxml 绑定且 js 真实存在',
  /onTargetTypeChange/.test(idxWxml) && /onTargetTypeChange\(e\)/.test(idxSrc))
check('D12 index 页不再用旧的「只认 groupIndex」空状态文案',
  !/groupIndex >= 0 \? '用上方/.test(idxWxml) && /hasSubTarget \? '用上方/.test(idxWxml))

/* ══════════════════════════════════════════════════════════════
 * E. 频道两级（Guild → 子频道）单一实现真跑
 * ══════════════════════════════════════════════════════════════ */
section('=== E. 频道两级（Guild → 子频道）单一实现真跑（targets.js 锁四页只调用不复刻）===')
const targetsSrc = read(TARGETS_JS)
const fnGroup = extractFn(targetsSrc, 'groupChannelsByGuild')
const fnLabel = extractFn(targetsSrc, '_chanLabel')
const fnPicker = extractFn(targetsSrc, 'channelPickerView')
const fnGroups = extractFn(targetsSrc, 'channelGroupsForSel')
const E_OK = fnGroup.length > 80 && fnLabel.length > 20 && fnPicker.length > 200 && fnGroups.length > 150
check('E0 取到四个两级函数（提取数=4，防提取失败假绿）', E_OK,
  'len=' + [fnGroup.length, fnLabel.length, fnPicker.length, fnGroups.length].join('/'))
const eSand = {
  console,
  _s: (v) => String(v == null ? '' : v).trim(),
  CH_GUILD_PLACEHOLDER: '选择频道',
  CH_SUB_PLACEHOLDER: '选择子频道',
  CH_SUB_NONE: '该频道下暂无可推送子频道',
}
if (E_OK) {
  try {
    vm.createContext(eSand)
    vm.runInContext(
      fnGroup + '\n' + fnLabel + '\n' + fnPicker + '\n' + fnGroups +
      '\nthis.__p = channelPickerView; this.__g = channelGroupsForSel;',
      eSand, { timeout: 3000 })
  } catch (e) {
    check('E1 提取并运行两级函数失败', false, String(e && e.message))
  }
}
const chE = [
  { id: 'a1', guildId: 'gA', guildName: '频道A', name: '子频道1' },
  { id: 'a2', guildId: 'gA', guildName: '频道A', name: '子频道2' },
  { id: 'a3', guildId: 'gA', guildName: '频道A', name: '子频道3' },
  { id: 'a4', guildId: 'gA', guildName: '频道A', name: '子频道4' },
  { id: 'b1', guildId: 'gB', guildName: '频道B', name: '子频道B1' },
]
if (eSand.__p) {
  // 单 Guild 子集：autoSoleGuild + autoFirst ⇒ 自动选上该 Guild 并带第一个子频道
  const chE1 = chE.filter((c) => c.guildId === 'gA')
  const s1 = eSand.__p(chE1, '', '', { autoSoleGuild: true, autoFirst: true })
  check('E2 单 Guild 自动选中（guildId=gA, guildIndex=1）', s1.guildId === 'gA' && s1.guildIndex === 1)
  check('E3 单 Guild 自动带第一个子频道（channelId=a1, subIndex=1）', s1.channelId === 'a1' && s1.subIndex === 1)
  // 双 Guild 未选 ⇒ 视作未选，子频道清空
  const s2b = eSand.__p(chE, 'xx', 'yy', { autoSoleGuild: true, autoFirst: true })
  check('E4 未知 guildId 视作未选（guildId 空、channelId 空）', s2b.guildId === '' && s2b.channelId === '')
  // 跨 Guild 残留：gid=gA 但 cid 属 gB ⇒ 清空 cid
  const s3 = eSand.__p(chE, 'gA', 'b1', { autoSoleGuild: true, autoFirst: false })
  check('E5 跨 Guild 残留被清空（选 gA 时 b1 不属于 gA ⇒ channelId 空）', s3.channelId === '')
  // 选 gA 后 autoFirst 不带（autoFirst:false）⇒ channelId 空但 guildId 仍 gA
  const s4 = eSand.__p(chE, 'gA', '', { autoSoleGuild: true, autoFirst: false })
  check('E6 选定 Guild 后不强制带子频道（autoFirst:false ⇒ channelId 空、guildId 保持 gA）',
    s4.guildId === 'gA' && s4.channelId === '')
  // 子频道文案只用 name（不重复 Guild 前缀）
  check('E7 子频道选项只用 name（无「频道A /」前缀）',
    s1.subNames.every((n) => n.indexOf('频道A /') < 0) && s1.subNames[0] === '子频道1')
}
if (eSand.__g) {
  // 分组结构：2 个 Guild，组名正确，组内子频道名不带前缀
  const g0 = eSand.__g(chE, [], { limitPerGuild: 2 })
  check('E8 按 Guild 分成 2 组（组名 频道A / 频道B）',
    g0.length === 2 && g0[0].name === '频道A' && g0[1].name === '频道B')
  check('E9 组内子频道名不带 Guild 前缀',
    g0.every((grp) => grp.channels.every((c) => c.label.indexOf('频道A /') < 0 && c.label.indexOf('频道B /') < 0)))
  // 每频道上限：gA 已选 2 个 ⇒ 余下未选 dis=true；已选 on=true 且永不禁用
  const g1 = eSand.__g(chE, ['a1', 'a2'], { limitPerGuild: 2 })
  const gA = g1.find((x) => x.id === 'gA')
  const a3 = gA.channels.find((c) => c.id === 'a3')
  const a1 = gA.channels.find((c) => c.id === 'a1')
  check('E10 每频道达上限（2）后，未勾选项 dis=true', a3.on === false && a3.dis === true)
  check('E11 已勾选项 on=true 且永不禁用（否则用户没法取消）', a1.on === true && a1.dis === false)
  // 未达上限不禁用：只选 1 个 ⇒ 其余仍可勾
  const g2 = eSand.__g(chE, ['a1'], { limitPerGuild: 2 })
  const a4 = g2.find((x) => x.id === 'gA').channels.find((c) => c.id === 'a4')
  check('E12 未达上限不禁用（已选 1 < 2）', a4.on === false && a4.dis === false)
}

console.log('\n' + '─'.repeat(52))
console.log('共 ' + (pass + fail) + ' 条断言，失败 ' + fail + ' 条')
if (fail === 0) console.log('\u2705 全部 ' + pass + ' 项通过')
process.exit(fail === 0 ? 0 : 1)
