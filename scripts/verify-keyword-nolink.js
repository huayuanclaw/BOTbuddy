/**
 * 守卫：关键词推送「标题即链接、绝不露网址」
 * ─────────────────────────────────────────────────────────────
 * 固化自 2026-10-09 用户诉求（附群推送两张截图）。
 *
 * 背景（两个露网址的口子，缺一不可堵）：
 *   ① 【卡片】新浪搜索 / 微博的 title 自带「@媒体 http://t.cn/短链」，会作为 `[标题](url)`
 *      的**链接文字**一起渲染 ⇒ markdown 卡片里又露出裸网址。
 *   ② 【降级】markdown 发送失败时走纯文本降级，旧实现刻意 `tx.push('   ' + url)`
 *      （纯文本没有超链接能力）⇒ 整条消息就是一串裸网址。
 *   用户选择「绝不露网址」：标题里夹带的网址要净化；纯文本降级也不再裸贴 URL
 *   （代价知情：降级消息不可点，故 markdown 必须一次发成功）。
 *
 * 本次锁死：
 *   · 云端 _newsCleanTitle 存在，_kwBuildKwMsg 用它生成 link 与 tx；且净化只在渲染层（不动五元组 title）
 *   · 云端**不再**出现裸贴 URL 行
 *   · 本地 keyword_fetcher._clean_title 存在，build_kw_message 用它，且不再 `tx.append("   " + url)`
 *   · 【真跑】云端 _newsCleanTitle 与本地 _clean_title 跑**同一张用例表**，逐条结果必须一致
 *     （两端不一致 ⇒ 同一份订阅「小程序测试推送」与「本地到点推送」两种观感）
 *   · markdown 失败必须落 console.warn（降级是静默的，不落日志则真因不可查）
 *
 * 运行：node scripts/verify-keyword-nolink.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const os = require('os')
const vm = require('vm')
const cp = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const API = P('cloudfunctions', 'qq-bot-api', 'index.js')
const PY = P('src', 'modules', 'keyword_fetcher.py')
const SCH = P('src', 'modules', 'scheduler.py')

const read = (p) => { const s = fs.readFileSync(p, 'utf8'); if (!s.trim()) throw new Error('空文件：' + p); return s }
const apiSrc = read(API)
const pySrc = read(PY)
const schSrc = read(SCH)
const botApiSrc = read(P('src', 'modules', 'bot_api.py'))

let pass = 0, fail = 0
function check (label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}
function section (t) { console.log('\n' + t) }

// 提取 `function NAME(...) {...}` 整段（按花括号配平；跟踪字符串，防止 `' '` 里的花括号误判）
function extractFn (src, name) {
  const re = new RegExp('function ' + name + '\\([^)]*\\)\\s*\\{')
  const m = re.exec(src)
  if (!m) return ''
  let i = m.index + m[0].length - 1, depth = 0, inStr = null, esc = false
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
    else if (c === '}') { depth--; if (depth === 0) return src.slice(m.index, i + 1) }
  }
  return ''
}

// Python 函数整段：缩进捕获必须用 [ \t]（\s 含换行会吞上一行空白 ⇒ 缩进虚高 ⇒ 只返回一小段）
function extractPyFn (src, name) {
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

// 用例表：期望值由**云端真跑**核对（不是手写猜的），本地再与之逐条比对。
//   覆盖：夹带 @媒体+短链 / 正文中间夹链接 / 纯链接标题（保底）/ 结尾悬空 @媒体 / 空串 / 无污染（快路径）
const CASES = [
  ['标题正文 @新浪新闻 http://t.cn/AXi2FL6t', '标题正文'],
  ['【#新郎婚礼当天看病离世 医院近期成被执行人#】35岁新郎婚礼当天身体不适，赶往医院急诊科就诊后离世；该院目前已被限制高消费，且 @新浪新闻 http://t.cn/AXi2FL6t',
    '【#新郎婚礼当天看病离世 医院近期成被执行人#】35岁新郎婚礼当天身体不适，赶往医院急诊科就诊后离世；该院目前已被限制高消费，且'],
  ['央媒看哈尔滨 | 新闻联播...', '央媒看哈尔滨 | 新闻联播...'],
  ['看这里https://a.com/x 还有后续', '看这里 还有后续'],
  ['http://t.cn/abc', 'http://t.cn/abc'],
  ['新闻 · @央视新闻', '新闻'],
  ['   ', ''],
  ['图片新闻（三）-中国质量新闻网', '图片新闻（三）-中国质量新闻网'],
  // 零宽空格（U+200B）必须被**先剥掉**：新浪「微博原创」条目标题结尾普遍挂一个 U+200B，
  //   而 `\s` 不含它 ⇒ `\s*@媒体\s*$` 匹配不到结尾 ⇒ @媒体 残留（2026-10-09 真实数据，截图每条都带）。
  ['中国公民尽快撤离或转移！中使馆紧急提醒@新浪新闻 http://t.cn/AXlLPlAS \u200b',
    '中国公民尽快撤离或转移！中使馆紧急提醒'],
  ['【#许家印遭昔日盟友追讨101亿港元#】昔日盟友隔空互诉！地产大佬张松桥起诉许家印追讨101亿港元，一周前刚被恒大清盘人索偿186.5亿港元。@新浪新闻 http://t.cn/AXlLviwb \u200b',
    '【#许家印遭昔日盟友追讨101亿港元#】昔日盟友隔空互诉！地产大佬张松桥起诉许家印追讨101亿港元，一周前刚被恒大清盘人索偿186.5亿港元。'],
]
const CASE_IN = CASES.map((c) => c[0])
const CASE_WANT = CASES.map((c) => c[1])

// 源码里的正则字面量 → 归一化文本（JS 把 `/` 写成 `\/`，Python 不写；比对前统一）
const normRe = (s) => s.replace(/\\\//g, '/')
// 净化三步的「同款」判据（子串比对，避免正则转义踩坑）
const STEP_DEL_URL = '\\s*https?://\\S+'
const STEP_DEL_MEDIA = '\\s*@[^\\s@]{1,24}\\s*$'
const STEP_TRIM_SEP = '[\\s·|、,，;；\\-–—]+$'
const hasAllSteps = (src) => {
  const n = normRe(src)
  return n.includes(STEP_DEL_URL) && n.includes(STEP_DEL_MEDIA) && n.includes(STEP_TRIM_SEP)
}

/* ══════════════════════════════════════════════════════════════
 * A. 云端：标题净化 + 渲染接线 + 不留裸贴
 * ══════════════════════════════════════════════════════════════ */
section('=== A. 云端（cloudfunctions/qq-bot-api）===')
const cleanFnSrc = extractFn(apiSrc, '_newsCleanTitle')
check('A0 取到 _newsCleanTitle 整段（提取失败 ⇒ 后续断言全跳过 ⇒ 假绿）',
  cleanFnSrc.length > 200, 'len=' + cleanFnSrc.length)

let jsClean = null
try { jsClean = vm.runInNewContext(cleanFnSrc + '; _newsCleanTitle', {}) } catch (e) { jsClean = null }
check('A1 _newsCleanTitle 可被真跑（vm 加载成功）', typeof jsClean === 'function')

const jsGot = jsClean ? CASE_IN.map((t) => { try { return jsClean(t) } catch (e) { return '<throw:' + e.message + '>' } }) : []
const jsBad = jsGot.map((v, i) => (v === CASE_WANT[i] ? null : i + ': got=' + JSON.stringify(v) + ' want=' + JSON.stringify(CASE_WANT[i]))).filter(Boolean)
check('A2 【真跑】云端净化结果 = 用例表期望（' + CASES.length + ' 例）',
  jsGot.length === CASES.length && jsBad.length === 0, jsBad.join(' ; '))
check('A2b 净化三步与云端实现一致', hasAllSteps(cleanFnSrc), cleanFnSrc ? '' : '提取失败')

const buildFn = extractFn(apiSrc, '_kwBuildKwMsg')
check('A3 取到 _kwBuildKwMsg 整段', buildFn.length > 800, 'len=' + buildFn.length)
const txLines = (buildFn.match(/tx\.push\([^\n]*/g) || []).map((s) => s.trim())
check('A4 降级行用 cleanTitle（不再用未净化的 title）',
  txLines.some((l) => l.includes("n + '. '") && l.includes('cleanTitle')), txLines.join(' | '))
check('A5 🚫 降级行不再裸贴 URL（露网址的第二个口子必须堵死）',
  txLines.filter((l) => !l.includes('cleanTitle')).filter((l) => /\burl\b|\+ title\)/.test(l)).length === 0,
  txLines.join(' | '))
check('A6 link 用净化后标题，且链接目标走 _kwPickLink（url 为空时可从标题抽 t.cn）',
  buildFn.includes('const cleanTitle = _newsCleanTitle(title)') &&
  buildFn.includes('const realUrl = _kwPickLink(title, url)') &&
  buildFn.includes('_kwMdLink(cleanTitle, realUrl)'))
check('A7 净化只在渲染层：五元组工厂不调用它（否则历史去重键变 ⇒ 会重推旧闻）',
  !/_kwItem[\s\S]{0,400}?_newsCleanTitle/.test(apiSrc) && !/_newsItem[\s\S]{0,400}?_newsCleanTitle/.test(apiSrc))
// 2026-10-09 假成功修复后：markdown 失败分两条更精确的日志落痕（异常→降级 / 返回但未成功=疑似 200 假成功）。
//   两者缺一不可：只锁旧措辞会在日志改进后假红，故锁「两类失败路径都落 console.warn」这一契约。
check('A8 markdown 失败落 console.warn（异常→降级 + 返回但未成功两条路径都要留痕）',
  apiSrc.includes("console.warn('[kw] markdown 发送异常→降级纯文本")
  && apiSrc.includes("console.warn('[kw] markdown 发送返回但未成功")
  && apiSrc.includes('mdErr = _errStr(e)'))

/* ══════════════════════════════════════════════════════════════
 * B. 本地（src/modules/keyword_fetcher.py）：同口径镜像
 * ══════════════════════════════════════════════════════════════ */
section('=== B. 本地（src/modules/keyword_fetcher.py）===')
const pyCleanSrc = extractPyFn(pySrc, '_clean_title')
check('B0 取到 _clean_title 整段（提取失败 ⇒ 假绿）', pyCleanSrc.length > 200, 'len=' + pyCleanSrc.length)
check('B1 净化三步与云端同款', hasAllSteps(pyCleanSrc))
check('B2 build_kw_message 用 _clean_title 生成 clean_title 并喂给链接文字（链接目标走 _pick_link）',
  pySrc.includes('clean_title = self._clean_title(title)') &&
  pySrc.includes('link_url = self._pick_link(title, url)') &&
  pySrc.includes('self._md_link(clean_title, link_url)'))
check('B3 🚫 本地不再 `tx.append("   " + url)` 裸贴', !/tx\.append\(\s*"   " \+ url\s*\)/.test(pySrc))
check('B4 本地降级行用 clean_title',
  pySrc.includes('tx.append(f"{n}. "') && pySrc.includes('+ clean_title)'))

/* ── B5/B6 真跑本地：同一张用例表，结果必须与云端逐条一致 ── */
function resolvePython () {
  const cands = [process.env.WB_PYTHON, 'python', 'python3'].filter(Boolean)
  for (const c of cands) {
    try {
      const out = cp.execFileSync(c, ['-c', 'import sys;print(sys.version.split()[0])'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      if (out && out.trim()) return c
    } catch (_) {}
  }
  return ''
}
function runPyClean (py, fnSrc, inputs) {
  const script = [
    'import re, json, textwrap',
    'SRC = ' + JSON.stringify(fnSrc),
    // ⚠️ exec 的 globals 就是该函数的 __globals__：`re` 必须放进 ns，
    //    否则函数体里的 re.sub 会 NameError（本守卫第一版就是这么挂的）。
    'ns = {"re": re}',
    'exec(textwrap.dedent(SRC), ns)',
    'fn = ns["_clean_title"]',
    'CASES = json.loads(' + JSON.stringify(JSON.stringify(inputs)) + ')',
    'print(json.dumps([fn(c) for c in CASES], ensure_ascii=False))',
  ].join('\n')
  const tmp = path.join(os.tmpdir(), 'kw_nolink_' + process.pid + '.py')
  fs.writeFileSync(tmp, script, 'utf8')
  try {
    const out = cp.execFileSync(py, [tmp], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return JSON.parse(out.trim())
  } finally {
    try { fs.unlinkSync(tmp) } catch (_) {}
  }
}
// 通用：把某个 Python 静态方法抽出来真跑（cases 为「参数数组」的数组）
function runPyFn2 (py, fnSrc, fnName, cases) {
  const script = [
    'import re, json, textwrap',
    'SRC = ' + JSON.stringify(fnSrc),
    'ns = {"re": re}',
    'exec(textwrap.dedent(SRC), ns)',
    'fn = ns[' + JSON.stringify(fnName) + ']',
    'CASES = json.loads(' + JSON.stringify(JSON.stringify(cases)) + ')',
    'print(json.dumps([fn(*c) for c in CASES], ensure_ascii=False))',
  ].join('\n')
  const tmp = path.join(os.tmpdir(), 'kw_fn2_' + process.pid + '.py')
  fs.writeFileSync(tmp, script, 'utf8')
  try {
    const out = cp.execFileSync(py, [tmp], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return JSON.parse(out.trim())
  } finally {
    try { fs.unlinkSync(tmp) } catch (_) {}
  }
}
if (!pyCleanSrc) {
  check('B5 【真跑】本地 _clean_title 与云端逐条一致', false, 'Python 函数提取失败')
} else {
  const py = resolvePython()
  if (!py) {
    console.log('  ⚠️  未找到 python 解释器 ⇒ 跳过 B5/B6 跨端真跑（静态 B1~B4 仍生效；这不是「通过」）')
  } else {
    let pyGot = null, pyErr = ''
    try { pyGot = runPyClean(py, pyCleanSrc, CASE_IN) } catch (e) { pyErr = e.message }
    const cross = (pyGot || []).map((v, i) => (v === jsGot[i] ? null : i + ': py=' + JSON.stringify(v) + ' js=' + JSON.stringify(jsGot[i]))).filter(Boolean)
    check('B5 【真跑】' + py + ' 上 _clean_title 与云端 _newsCleanTitle 逐条一致（' + CASES.length + ' 例）',
      !!pyGot && pyGot.length === jsGot.length && cross.length === 0, pyErr || cross.join(' ; '))
    const want = (pyGot || []).map((v, i) => (v === CASE_WANT[i] ? null : i + ': got=' + JSON.stringify(v))).filter(Boolean)
    check('B6 【真跑】本地净化结果 = 用例表期望（防止两端一起错）',
      !!pyGot && want.length === 0, want.join(' ; '))
  }
}

/* ══════════════════════════════════════════════════════════════
 * C. 打通性：降级只是兜底，markdown 仍是主路径
 * ══════════════════════════════════════════════════════════════ */
section('=== C. 打通性（降级只是兜底，markdown 仍是主路径）===')
check('C1 本地 scheduler 群/私聊仍 markdown 优先',
  schSrc.includes('send_group_message(group_openid=gid, markdown={"content": msg["markdown"]})') &&
  schSrc.includes('send_c2c_message(openid=openid, markdown={"content": msg["markdown"]})'))
check('C2 群/私聊降级时发的确实是 msg["text"]（不是又拼一份带 URL 的）',
  schSrc.includes('send_group_message(group_openid=gid, content=msg["text"])') &&
  schSrc.includes('send_c2c_message(openid=openid, content=msg["text"])'))
// 🚨 频道目标**不再**走「原生 markdown → 纯文本」这条群/私聊降级链 —— 那正是 50056 的根因：
//    QQ 频道有两套互不相通的接口，必须按子频道类型分派。本地频道推送改走 _send_kw_channel（先发帖）。
check('C3 🚫 本地频道分支不再直接发原生 markdown（旧路径 = 50056「不允许发送原生 markdown」根因）',
  !schSrc.includes('send_channel_message(cid, markdown={"content": msg["markdown"]})'))
check('C4 本地频道分支改走 _send_kw_channel（按子频道类型分派）',
  schSrc.includes('return await self._send_kw_channel(cid, msg)'))

/* ══════════════════════════════════════════════════════════════
 * D. 前端：降级必须可见（否则用户只看到「点不动」，无从判断是 bug 还是 QQ 拒卡）
 * ══════════════════════════════════════════════════════════════ */
section('=== D. 前端（小程序关键词订阅页）===')
const feSrc = read(P('miniprogram', 'pages', 'subscribe', 'keyword', 'index', 'index.js'))
check('D1 测试推送在 sendMode=text 时弹出降级原因（必须带上云端回的 markdownFallbackReason）',
  feSrc.includes("sendMode === 'text'") && feSrc.includes('markdownFallbackReason'))
check('D2 正常路径仍是成功 toast（不要把降级提示错当常态）', feSrc.includes('已推送到'))

/* ══════════════════════════════════════════════════════════════
 * E. 「点得动」：url 为空的条目必须从标题里抽到链接目标
 *    （2026-10-09 用户实报「网址没了，但点击文字不跳转」的根因：
 *      新浪搜索的「微博原创」条目 **url 字段为空**，真实网址只夹在标题里 ⇒ _kwMdLink 退化成纯文字）
 * ══════════════════════════════════════════════════════════════ */
section('=== E. 链接可取（点得动）===')
const pickFnSrc = extractFn(apiSrc, '_kwPickLink')
check('E0 取到 _kwPickLink 整段（提取失败 ⇒ 后续假绿）', pickFnSrc.length > 150, 'len=' + pickFnSrc.length)
let jsPick = null
try { jsPick = vm.runInNewContext(pickFnSrc + '; _kwPickLink', {}) } catch (e) { jsPick = null }
check('E1 _kwPickLink 可被真跑', typeof jsPick === 'function')
// [title, url, want]
const LINK_CASES = [
  // ① 微博原创：url 空，标题夹 t.cn ⇒ 抽出并升 https（用户实报场景，最关键一例）
  ['中国公民尽快撤离或转移！中使馆紧急提醒@新浪新闻 http://t.cn/AXlLPlAS \u200b', '', 'https://t.cn/AXlLPlAS'],
  // ② 已有 url ⇒ 原样采用（http 升 https）
  ['新闻后续：一条短视频终结24年寻亲路', 'https://k.sina.com.cn/article_x.html?from=mood', 'https://k.sina.com.cn/article_x.html?from=mood'],
  ['标题 http://a.com/x', 'http://b.com/y', 'https://b.com/y'],
  // ③ url 空 且 标题无链接 ⇒ 空串（渲染层退化为纯标题，确实无链接可给）
  ['亚运会新闻速递', '', ''],
  // ④ 非法 url（带空格）不可用 ⇒ 回退到标题里的链接
  ['标题 http://t.cn/AAA', 'http://bad url/x', 'https://t.cn/AAA'],
]
const pickGot = jsPick ? LINK_CASES.map((c) => { try { return jsPick(c[0], c[1]) } catch (e) { return '<throw:' + e.message + '>' } }) : []
const pickBad = pickGot.map((v, i) => (v === LINK_CASES[i][2] ? null : i + ': got=' + JSON.stringify(v) + ' want=' + JSON.stringify(LINK_CASES[i][2]))).filter(Boolean)
check('E2 【真跑】_kwPickLink 结果 = 用例表（' + LINK_CASES.length + ' 例，含 url 空→抽 t.cn）',
  pickGot.length === LINK_CASES.length && pickBad.length === 0, pickBad.join(' ; '))
check('E3 渲染层接线：_kwBuildKwMsg 的链接目标走 _kwPickLink（不是直接用 url）',
  buildFn.length > 800 && buildFn.includes('const realUrl = _kwPickLink(title, url)') && buildFn.includes('_kwMdLink(cleanTitle, realUrl)'))
// 本地同款
const pyPickSrc = extractPyFn(pySrc, '_pick_link')
check('E4 本地有 _pick_link 且 build_kw_message 接上（两端必须一致）',
  pyPickSrc.length > 150 && pySrc.includes('self._md_link(clean_title, link_url)'))
if (!pyPickSrc) {
  check('E5 【真跑】本地 _pick_link 与云端逐条一致', false, 'Python _pick_link 提取失败')
} else {
  const py2 = resolvePython()
  if (!py2) {
    console.log('  ⚠️  未找到 python 解释器 ⇒ 跳过 E5/E6 跨端真跑（静态 E3/E4 仍生效；这不是「通过」）')
  } else {
    let pyPick = null, e2 = ''
    try { pyPick = runPyFn2(py2, pyPickSrc, '_pick_link', LINK_CASES.map((c) => [c[0], c[1]])) } catch (e) { e2 = e.message }
    const cross2 = (pyPick || []).map((v, i) => (v === pickGot[i] ? null : i + ': py=' + JSON.stringify(v) + ' js=' + JSON.stringify(pickGot[i]))).filter(Boolean)
    check('E5 【真跑】本地 _pick_link 与云端 _kwPickLink 逐条一致（' + LINK_CASES.length + ' 例）',
      !!pyPick && pyPick.length === pickGot.length && cross2.length === 0, e2 || cross2.join(' ; '))
    const want2 = (pyPick || []).map((v, i) => (v === LINK_CASES[i][2] ? null : i + ': got=' + JSON.stringify(v))).filter(Boolean)
    check('E6 【真跑】本地 _pick_link 结果 = 用例表（防两端一起错）', !!pyPick && want2.length === 0, want2.join(' ; '))
  }
}

/* ══════════════════════════════════════════════════
 * F. 频道帖「文字即链接」的可靠载体：论坛帖 format=4 RichText（URLElem）
 *    （2026-10-09 用户实报三轮收敛：①「点不开链接」→ ②「打开帖子没内容」→
 *      ③「点标题文字跳转，而不是点下面的『打开第N条』」）
 *    载体根因：平台把论坛帖归一化为 RichText JSON 存储；format=3 markdown 对**真实文章 URL**
 *          （新浪 doc-xxx.shtml / 带 query 参数等含特殊字符的长 URL）会被归一化整条丢弃
 *          ⇒ 标题变纯文字不可点。format=4 RichText 的 URLElem{url,desc} 把 URL 当原始字符串存，
 *          不解析 markdown 语法 ⇒ 链接 100% 保住可点（已用真实发帖回读实证）。
 *    🚨 段落形态契约：URLElem 必须**独占一段**（「文本+URLElem 混同一段」会中断渲染 ⇒ 打开帖子没内容）。
 *    🎯 观感契约：URLElem.desc = **条目文字本身**（「n. 标题」）⇒ 点标题直接跳转，不再另列「打开第N条」芯片。
 * ══════════════════════════════════════════════════ */
section('=== F. 频道「链接可点 + 打开有内容」载体：论坛帖 format=4 RichText（URLElem）===')
const rtBuildFn = extractFn(apiSrc, '_kwRichTextFromItems')
check('F0 取到 _kwRichTextFromItems 整段（提取失败 ⇒ 后续假绿）', rtBuildFn.length > 300, 'len=' + rtBuildFn.length)
let jsRt = null
try { jsRt = vm.runInNewContext(rtBuildFn + '; _kwRichTextFromItems', {}) } catch (e) { jsRt = null }
check('F1 _kwRichTextFromItems 可被真跑', typeof jsRt === 'function')
// 真跑：① 有 URL 的条目 → 产出 type:4 URLElem{url,desc}；② 无 URL 的条目 → 纯标题（无 URLElem）
const rtOut = jsRt ? jsRt('📡 **关键词快讯（测试）**', '⏰ 2026-10-09 15:00', '',
  [{ n: 1, title: '祝桥要建新公园', url: 'https://www.toutiao.com/article/7456?from=subscribe' },
   { n: 2, title: '无链接纯标题', url: '' }], ['新浪新闻']) : '{}'
let rtObj = null
try { rtObj = JSON.parse(rtOut) } catch (e) { rtObj = null }
const rtParas = (rtObj && rtObj.paragraphs) || []
const rtHasUrl = rtParas.some((p) => (p.elems || []).some((e) => e.type === 4 && e.url && e.url.url && e.url.desc))
// 🎯 观感契约（2026-10-09 用户诉求「点击上面的文字跳转，而不是点下面的『打开第N条』」）：
//    把**条目文字本身**做成可点 URLElem（desc = 「n. 标题」）⇒ 点标题直接跳转，不再另列芯片。
// 🚨 段落形态契约：每个 URLElem **独占一段**（旧结构「文本+URLElem 混同一段」会中断渲染 ⇒ 打开帖子没内容）。
const rtUrlParas = rtParas.filter((p) => (p.elems || []).some((e) => e.type === 4))
const rtDescIsItemText = rtUrlParas.some((p) => (p.elems || [])
  .some((e) => e.type === 4 && ((e.url || {}).desc) === '1. 祝桥要建新公园' && ((e.url || {}).url)))
const rtUrlStandalone = rtUrlParas.length > 0 && rtUrlParas.every((p) => (p.elems || []).length === 1)
const rtNoChip = !rtParas.some((p) => (p.elems || []).some((e) => e.type === 4
  && /打开第|🔗/.test(String(((e.url || {}).desc) || ''))))
const rtNoUrlItemPlain = rtParas.some((p) => (p.elems || [])
  .some((e) => e.type === 1 && ((e.text || {}).text) === '2. 无链接纯标题'))
check('F2 【真跑】有 URL 条目产出可点 URLElem{url,desc}', rtHasUrl)
check('F3 【真跑】条目文字本身即可点（URLElem.desc = 「1. 祝桥要建新公园」）', rtDescIsItemText)
check('F3a 【真跑】URLElem 独占段落（不与文本元素混排，防渲染中断）', rtUrlStandalone,
  'urlParas=' + rtUrlParas.length)
check('F3b 【真跑】无 URL 条目退化为纯标题（不伪造链接）', rtNoUrlItemPlain)
check('F3c 【真跑】不再另列「🔗 打开第N条」芯片（desc 不含 打开第/🔗）', rtNoChip)
check('F4 字段命名 = url:{url,desc}（非 url_elem；后者会被平台存成空 url 而丢链）',
  rtOut.includes('"url":{"url"') && !rtOut.includes('url_elem'))
check('F5 _kwBuildKwMsg 收集 rtItems 并产出 richText + 显式 title 字段',
  buildFn.includes('rtItems.push') && buildFn.includes('_kwRichTextFromItems(')
  && buildFn.includes('richText: richText') && buildFn.includes('title: title'))
const chanFormF = extractFn(apiSrc, '_chanForm')
check('F6 论坛分支优先采用 card.richText 并标 format: 4',
  chanFormF.includes('card.richText') && chanFormF.includes('format: 4') && chanFormF.includes('content: rt'))
check('F6b 论坛标题优先 card.title（防「第一条新闻被当成帖子标题」）',
  chanFormF.includes('card && card.title'))
// ── 本地镜像 ──
const pyRtSrc = extractPyFn(pySrc, '_build_rich_text')
check('F7 本地有 _build_rich_text 且与云端同口径产 rich_text', pyRtSrc.length > 300 && pySrc.includes('"rich_text": rich_text'))
const pyBuild = extractPyFn(pySrc, 'build_kw_message')
check('F8 本地 build_kw_message 收集 rt_items / 显式 title，并按新签名喂给 _build_rich_text',
  pyBuild.includes('rt_items.append')
  && pyBuild.includes('self._build_rich_text(head, now_line, mention, rt_items, used_labels)')
  && pyBuild.includes('"title": title'))
const py = resolvePython()
if (!pyRtSrc) {
  check('F9 【真跑】本地 _build_rich_text 产出 URLElem + 文字在前', false, 'Python 函数提取失败')
} else if (!py) {
  console.log('  ⚠️  未找到 python 解释器 ⇒ 跳过 F9 跨端真跑（静态 F7/F8 仍生效）')
} else {
  let e9 = ''
  try {
    const script = [
      'import json, textwrap',
      'SRC=' + JSON.stringify(pyRtSrc),
      'ns={"json":json}',
      'exec(textwrap.dedent(SRC), ns)',
      'class Fake: _build_rich_text=ns["_build_rich_text"]',
      'f=Fake()',
      'out=f._build_rich_text("📡 **关键词快讯（测试）**","⏰ 2026-10-09 15:00","",[{"n":1,"title":"祝桥要建新公园","url":"https://www.toutiao.com/article/7456?from=subscribe"},{"n":2,"title":"无链接纯标题","url":""}],["新浪新闻"])',
      'o=json.loads(out)',
      'paras=o["paragraphs"]',
      'elems=[(p.get("elems") or []) for p in paras]',
      'has_url=any(any(e.get("type")==4 and (e.get("url") or {}).get("url") for e in es) for es in elems)',
      'no_url=any(len(es)==1 and es[0].get("type")==1 and ((es[0].get("text") or {}).get("text"))=="2. 无链接纯标题" for es in elems)',
      'desc_item=any(any(e.get("type")==4 and ((e.get("url") or {}).get("desc"))=="1. 祝桥要建新公园" for e in es) for es in elems)',
      'url_paras=[es for es in elems if any(e.get("type")==4 for e in es)]',
      'url_standalone=len(url_paras)>0 and all(len(es)==1 for es in url_paras)',
      'no_chip=not any(any(e.get("type")==4 and any(t in str(((e.get("url") or {}).get("desc")) or "") for t in ("打开第","🔗")) for e in es) for es in elems)',
      'print(json.dumps({"has_url":has_url,"desc_item":desc_item,"url_standalone":url_standalone,"no_chip":no_chip,"no_url":no_url}))',
    ].join('\n')
    const tmp = path.join(os.tmpdir(), 'kw_rt_' + process.pid + '.py')
    fs.writeFileSync(tmp, script, 'utf8')
    const out = cp.execFileSync(py, [tmp], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const last = out.trim().split('\n').pop()
    const res = JSON.parse(last)
    check('F9 【真跑】本地 _build_rich_text：desc=条目文字 + 独占段 + 无芯片 + 无URL退化纯标题',
      res.has_url && res.desc_item && res.url_standalone && res.no_chip && res.no_url, JSON.stringify(res))
    try { fs.unlinkSync(tmp) } catch (_) {}
  } catch (e) { e9 = e.message; check('F9 【真跑】本地 _build_rich_text 产出 URLElem', false, e9) }
}
check('F10 本地 _forum_rich_text 已是 RichText JSON 时原样透传（防双重包裹丢链）',
  botApiSrc.includes('paragraphs') && botApiSrc.includes('透传'))
check('F11 本地 _send_kw_channel 首选 fmt=4 RichText（msg["rich_text"]）',
  schSrc.includes('msg.get("rich_text")') && schSrc.includes('fmt=4'))
check('F12 本地 _send_kw_channel 帖子标题取 msg["title"]（不再硬编码「📡 关键词快讯」）',
  schSrc.includes('msg.get("title")'))

console.log('\n' + '─'.repeat(54))
console.log('共 ' + (pass + fail) + ' 条断言，失败 ' + fail + ' 条')
if (fail === 0) console.log('✅ 全部 ' + pass + ' 项通过')
process.exit(fail === 0 ? 0 : 1)
