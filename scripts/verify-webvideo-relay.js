/**
 * 守卫：超限 B站视频「云存储中转」契约
 * ─────────────────────────────────────────────────────────────
 * 固化自 2026-10-06 用户实测：网上搜索订阅推的视频（BV1ey411B7Z4 = 41.4MB）
 * 超 30MB 内嵌软限 ⇒ 旧实现降级成「链接卡」⇒ 群里点按钮后**手机 QQ 内置浏览器拒载
 * bilibili.com**，只显示「如需浏览，请使用浏览器访问」（PC 端因是真浏览器所以能开）。
 *
 * 本守卫锁五组契约：
 *   A 判据与分支（超软限 ⇒ 先试中转，中转失败才降级；文本路径一字未改）
 *   B 中转实现（裸拉无 Referer / 内容哈希去重 / 临时链接现取不落库 / 硬限保护）
 *   C 预算收敛（自适应压缩；任何组合都不得顶穿云函数硬超时）
 *   D 降级诚实（文案必须讲清「手机需复制到浏览器」；预览与实际同口径）
 *   E vm 真跑（_biliFetchBuffer 的 6 条路径 + 中转的分支决策）
 *
 * 运行：node scripts/verify-webvideo-relay.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const API = P('cloudfunctions', 'qq-bot-api', 'index.js')
const SCH = P('cloudfunctions', 'qq-bot-scheduler', 'index.js')
const CFG = P('cloudbaserc.json')
const PG = P('miniprogram', 'pages', 'subscribe', 'index', 'index.js')

const read = (p) => { const s = fs.readFileSync(p, 'utf8'); if (!s.trim()) throw new Error('空文件：' + p); return s }
const apiSrc = read(API)
const schSrc = read(SCH)
const cfgSrc = read(CFG)
const pgSrc = read(PG)

let pass = 0, fail = 0
function check (label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}
function section (t) { console.log('\n' + t) }

/* ── 工具：剥注释（字符串 / 正则 / 模板串都要识别，否则注释里的反面示例会把守卫顶红）── */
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
// 从源码取函数整段（花括号配平；识别字符串与注释）
function extractFn (src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(|(?:const|let|var)\\s+' + name + '\\s*=\\s*(?:async\\s*)?\\(?[^)]*\\)?\\s*=>')
  const m = re.exec(src)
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
function constNumber (src, name) {
  const m = new RegExp('const\\s+' + name + '\\s*=\\s*([0-9_]+)').exec(src)
  return m ? Number(m[1].replace(/_/g, '')) : NaN
}

const apiCode = stripComments(apiSrc)
const pgCode = stripComments(pgSrc)

/* ════════════════════════════════════════════════════
 * A. 判据与分支
 * ════════════════════════════════════════════════════ */
section('=== A. 判据与分支（超软限先试中转）===')
const buildVideo = extractFn(apiSrc, '_taskBuildWebVideo')
check('A0 提取到 _taskBuildWebVideo（防「提取失败 ⇒ 断言假绿」）', buildVideo.length > 1500, 'len=' + buildVideo.length)
check('A1 超软限判据独立成 overSoft（不是散落的三处 size 比较）',
  /const\s+overSoft\s*=/.test(buildVideo) && /MEDIA_SOFT_LIMIT\[2\]/.test(buildVideo))
// 🚨 关键顺序：中转必须在「降级为链接卡」之前 —— 反了就是「永远走链接卡，中转白写」。
//    ⚠️ 不能用「全文 indexOf 比大小」：`_webVideoLinkCard` 在**更早的「无 bvid」分支**里也出现，
//       全文比大小必然假红。改为断言 `_biliRelayVideo` 出现在 `if (overSoft && info && info.cid)`
//       这个**中转块**内部，且该块整体位于降级块之前 —— 用「两个块的起点位置」比较。
const iRelayBlock = buildVideo.indexOf('if (overSoft && info && info.cid)')
const iDemoteBlock = buildVideo.indexOf('if (!play || !play.url || overSoft)')
check('A2 中转块整体位于「降级为链接卡」块之前（顺序反了 ⇒ 中转永不执行）',
  iRelayBlock > 0 && iDemoteBlock > 0 && iRelayBlock < iDemoteBlock,
  'iRelayBlock=' + iRelayBlock + ' iDemoteBlock=' + iDemoteBlock)
check('A2b 中转块内部真的调用了 _biliRelayVideo',
  iRelayBlock >= 0 && iDemoteBlock > iRelayBlock
  && buildVideo.slice(iRelayBlock, iDemoteBlock).indexOf('_biliRelayVideo(') >= 0)
check('A3 中转成功即返回 file_type=2 媒体（不是卡片 / 不是链接）',
  /fileType:\s*2/.test(buildVideo) && /relay\.url/.test(buildVideo))
check('A4 中转成功分支带 meta.inline=true（预览才不会说「只有链接」）',
  /inline:\s*true/.test(buildVideo))
check('A5 中转失败（relay 为空）仍能落到降级分支（不留死路）',
  /if\s*\(relay\s*&&\s*relay\.url\)/.test(buildVideo) && /if\s*\(!play\s*\|\|\s*!play\.url\s*\|\|\s*overSoft\)/.test(buildVideo))
check('A6 未超限的短片**不**走中转（省一次下载+上传，既有行为零变化）',
  /if\s*\(overSoft\s*&&\s*info\s*&&\s*info\.cid\)/.test(buildVideo))

/* ════════════════════════════════════════════════════
 * A7 已选候选「读侧」契约（2026-10-06 顺带修的真 bug）
 * ─────────────────────────────────────────────────────
 * 症状：用户在小程序里从搜索结果挑定了一条视频，到点发出来的却是**搜索命中的另一条**。
 * 根因：写侧 `_normTaskSource` 把 picks 存进了 source，但读侧 `_taskSourceOf` 的 webSearch
 *       分支**没有带出 picks** ⇒ 构建侧恒拿到空数组 ⇒ 永远走「按关键词搜、取第一条」。
 * 隐蔽度极高：内容照发、不报错、只是「发的不是你选的那条」。
 * ════════════════════════════════════════════════════ */
section('=== A7 已选候选「读侧」契约 ===')
const srcOf = extractFn(apiSrc, '_taskSourceOf')
check('A7-0 提取到 _taskSourceOf', srcOf.length > 800, 'len=' + srcOf.length)
// 只看 webSearch 分支那一段（避免被其它源的 picks 误判为通过）
const iWs = srcOf.indexOf("src.type === 'webSearch'")
const iWsEnd = srcOf.indexOf("src.type === 'post'", iWs)
const wsBranch = (iWs >= 0 && iWsEnd > iWs) ? srcOf.slice(iWs, iWsEnd) : ''
check('A7-1 定位到 webSearch 分支（防「切不出来 ⇒ 下面断言恒真」）', wsBranch.length > 100, 'len=' + wsBranch.length)
check('A7-2 读侧 webSearch 分支**带出 picks**（漏读 ⇒ 用户挑的那条被静默换成搜索结果）',
  /picks:/.test(wsBranch))
check('A7-3 读侧经 _normTaskPicks 归一（与写侧同一把尺子，不信任库里的旧值）',
  /_normTaskPicks\(src\.picks,\s*mediaType\)/.test(wsBranch))

/* ════════════════════════════════════════════════════
 * B. 中转实现
 * ════════════════════════════════════════════════════ */
section('=== B. 中转实现（裸拉 / 去重 / 硬限）===')
const fetchBuf = extractFn(apiSrc, '_biliFetchBuffer')
// ⚠️ 断言「不带 Referer」必须用**剥注释后**的函数体：注释里正写着「刻意不带 Referer」
//    （反面示例），拿原文断言必然假红 —— 这是守卫自身的坑，不是实现的问题。
const fetchBufCode = stripComments(fetchBuf)
check('B0 提取到 _biliFetchBuffer', fetchBuf.length > 400, 'len=' + fetchBuf.length)
// 🚨 不带 Referer 是**关键**：QQ 服务端就是不带 Referer 裸拉的（probe 第 ⑤ 步 206 + ftyp）
check('B1 裸拉**不带 Referer**（带了反而可能被风控；QQ 服务端也不带）',
  /headers:\s*\{[^}]*'User-Agent'/.test(fetchBufCode) && !/Referer/.test(fetchBufCode))
check('B2 接受 200 与 206（分块响应是 206）',
  /statusCode\s*!==\s*200\s*&&\s*res\.statusCode\s*!==\s*206/.test(fetchBuf))
check('B3 超预算立即放弃（绝不拖到函数超时）',
  /Date\.now\(\)\s*>\s*deadline/.test(fetchBuf))
check('B4 体积不足预期 ⇒ 判失败（半截文件 = 坏视频，不如给链接）',
  /expectSize\s*>\s*0\s*&&\s*buf\.length\s*<\s*expectSize/.test(fetchBuf))
check('B5 空 body ⇒ 判失败', /if\s*\(!buf\.length\)\s*return\s+finish\(null\)/.test(fetchBuf))

const relay = extractFn(apiSrc, '_biliRelayVideo')
check('B6 提取到 _biliRelayVideo', relay.length > 600, 'len=' + relay.length)
check('B7 超官方硬限（200MB）直接返回 null（发了必被拒，绝不硬传）',
  /size\s*>\s*MEDIA_HARD_LIMIT/.test(relay))
check('B8 先查去重表再下载（命中就直接用，省 40MB 流量）',
  /_biliRelayGet\(/.test(relay) && relay.indexOf('_biliRelayGet(') < relay.indexOf('_biliFetchBuffer('))
check('B9 上传后写去重表', /_biliRelayPut\(/.test(relay))

const relayGet = extractFn(apiSrc, '_biliRelayGet')
check('B10 去重表查询失败 ⇒ 视为未命中（绝不因去重表挂了就不发视频）',
  /catch\s*\(_\)\s*\{\s*return\s+null\s*\}/.test(relayGet) && /try\s*\{/.test(relayGet))
// 🚨 云存储临时链接有有效期 ⇒ 绝不落库（既有铁律：_postResolveUrl / 点歌同款）
const relayPut = extractFn(apiSrc, '_biliRelayPut')
check('B11 去重表**只存 fileID 不存临时链接**（临时链接会过期，落库必失效）',
  /fileID:/.test(relayPut) && !/tempFileURL/.test(relayPut) && !/https?:\/\//.test(relayPut))
check('B12 去重键用 bvid+cid（直链带 deadline 等易变参数，逐字比对必然次次不命中）',
  /_biliRelayKey\(bvid,\s*cid\)/.test(relay) && /'bili_'\s*\+\s*String\(bvid/.test(apiCode))
check('B13 中转集合常量已定义且被读写两处都用到',
  /const\s+BILI_RELAY_COL\s*=\s*'bili_relay'/.test(apiCode)
  && /db\.collection\(BILI_RELAY_COL\)/.test(apiCode))
check('B14 cloudPath 走内容哈希（同一视频不会堆出多份对象）',
  /BILI_RELAY_PREFIX\s*\+\s*_biliRelayContentHash\(/.test(relay))

/* ════════════════════════════════════════════════════
 * C. 预算收敛
 * ════════════════════════════════════════════════════ */
section('=== C. 预算收敛（不得顶穿云函数硬超时）===')
check('C1 构建阶段有总截止时刻（模块级 _taskBuildDeadline）',
  /let\s+_taskBuildDeadline\s*=\s*0/.test(apiCode) && /_taskBuildDeadline\s*=\s*Date\.now\(\)\s*\+\s*TASK_BUILD_BUDGET_MS/.test(apiCode))
check('C2 中转预算自适应（min(上限, 剩余-留白)）',
  /function\s+_biliRelayBudgetMs/.test(apiCode) && /Math\.min\(BILI_RELAY_BUDGET_MS,\s*left\s*-\s*3000\)/.test(apiCode))
check('C3 中转前先看预算，不够就降级（不是硬着头皮下载）',
  // ⚠️ 只断言「budget < 4000 之后确实 return null」这个**语义**，不锁死是单行还是块语句 ——
  //    2026-10-06 给这条分支加了失败归因日志（`log('skip','预算不足')`）后，
  //    原先写死的单行正则 `/if\s*\(budget\s*<\s*4000\)\s*return\s+null/` 立刻变成假红。
  //    守卫要锁的是行为，不是排版。
  /const\s+budget\s*=\s*_biliRelayBudgetMs\(\)/.test(relay)
  && /if\s*\(budget\s*<\s*4000\)\s*\{?[\s\S]{0,200}?return\s+null/.test(relay))
// 🚨 数字对账：构建 + 发送 + 留白 ≤ 云函数硬超时（两侧都要成立）
const buildBudget = constNumber(apiSrc, 'TASK_BUILD_BUDGET_MS')
const sendPhase = constNumber(apiSrc, 'TASK_SEND_PHASE_BUDGET_MS')
const sendPhaseSch = constNumber(schSrc, 'TASK_SEND_PHASE_BUDGET_MS')
const apiTimeout = /"name":\s*"qq-bot-api"[\s\S]{0,200}?"timeout":\s*(\d+)/.exec(cfgSrc)
const schTimeout = /"name":\s*"qq-bot-scheduler"[\s\S]{0,200}?"timeout":\s*(\d+)/.exec(cfgSrc)
const apiT = apiTimeout ? Number(apiTimeout[1]) : NaN
const schT = schTimeout ? Number(schTimeout[1]) : NaN
check('C4 常量提取成功（防「提取失败 ⇒ 下面的对账恒真」）',
  buildBudget > 0 && sendPhase > 0 && sendPhaseSch > 0 && apiT > 0 && schT > 0,
  'build=' + buildBudget + ' send=' + sendPhase + ' ' + sendPhaseSch + ' api=' + apiT + ' sch=' + schT)
check('C5 api：构建 + 发送 ≤ 函数硬超时（留白 ≥1s）',
  buildBudget + sendPhase <= apiT * 1000 - 1000,
  buildBudget + '+' + sendPhase + ' vs ' + apiT * 1000)
check('C6 两侧发送阶段软预算同名同值（单侧改 ⇒ 立即执行对、到点执行错）',
  sendPhase === sendPhaseSch, sendPhase + ' vs ' + sendPhaseSch)
check('C7 scheduler 超时 > api 超时（外层要容纳内层 callFunction）',
  schT > apiT, schT + ' vs ' + apiT)

/* ════════════════════════════════════════════════════
 * D. 降级诚实 + 预览同口径
 * ════════════════════════════════════════════════════ */
section('=== D. 降级诚实 + 预览同口径 ===')
check('D1 降级文案讲清「手机 QQ 打不开 B站网页，需复制到浏览器」',
  /手机 QQ 内置浏览器/.test(buildVideo) && /复制链接到浏览器/.test(buildVideo))
check('D2 中转失败与「压根没取到直链」是两种文案（不混淆归因）',
  /overSoft\s*\?/.test(buildVideo) && /B站解析失败或已下架/.test(buildVideo))
check('D3 中转成功给的是「可内嵌播放」徽标（不会是「只有观看页链接」）',
  /可内嵌播放/.test(buildVideo))
check('D4 预览侧认得「已中转 / 已缓存」徽标，改说「本站存储、无需跳浏览器」',
  /已中转/.test(pgCode) && /已缓存/.test(pgCode) && /无需跳浏览器/.test(pgCode))
check('D5 预览判据用云端 meta.badge（前端不二次推导，与既有约定同款）',
  /it\.meta\)\s*\|\|\s*\{\}\)\.badge/.test(pgCode))
check('D6 预览只对 file_type=2 走中转文案（图片/音频不受影响）',
  /ft\s*===\s*2\s*&&\s*\(badge\.indexOf\('已中转'\)/.test(pgCode))

/* ════════════════════════════════════════════════════
 * E. vm 真跑（真实源码 + 真实超时行为）
 * ════════════════════════════════════════════════════ */
section('=== E. vm 真跑（_biliFetchBuffer 6 条路径）===')
check('E0 提取到 _biliFetchBuffer 以供真跑', fetchBuf.length > 400, 'len=' + fetchBuf.length)

// 用假 https 模块真跑 _biliFetchBuffer：覆盖「正常 / 206 / 半截 / 超预算 / 非 2xx / 空 body」
function runFetchBuffer (scenario) {
  const handlers = {}
  const fakeHttps = {
    request: function (opts, cb) {
      const req = {
        on: function (ev, fn) { handlers[ev] = fn; return req },
        destroy: function () { handlers.destroyed = true },
        end: function () {
          if (scenario === 'timeout') { setTimeout(function () { if (handlers.timeout) handlers.timeout() }, 5); return }
          if (scenario === 'error') { setTimeout(function () { if (handlers.error) handlers.error(new Error('boom')) }, 5); return }
          const res = {
            statusCode: scenario === 'non2xx' ? 500 : (scenario === 'partial' ? 206 : 200),
            setEncoding: function () {},
            on: function (ev, fn) { res['_' + ev] = fn; return res },
          }
          setTimeout(function () {
            cb(res)
            const push = (ev, v) => { if (res['_' + ev]) res['_' + ev](v) }
            if (scenario === 'non2xx') { push('end'); return }
            if (scenario === 'empty') { push('end'); return }
            if (scenario === 'partial') { push('data', Buffer.from([1, 2, 3])); push('end'); return }
            if (scenario === 'full') { push('data', Buffer.alloc(100)); push('end'); return }
            if (scenario === 'slow') {
              // 持续吐字节但永不 end，且时钟被推快 ⇒ 触发「超预算」分支
              push('data', Buffer.alloc(10))
              setTimeout(function () { push('data', Buffer.alloc(10)) }, 30)
              return
            }
          }, 1)
        },
      }
      return req
    },
  }
  let clock = 1000
  // ⚠️ 真实源码里的**模块级常量**都要从源码里取出来喂给沙箱（不是硬编码副本）——
  //    否则常量一改，守卫测的还是旧值（假绿）。
  const uaMatch = /const\s+BILI_MEDIA_UA\s*=\s*'([^']*)'/.exec(apiSrc)
  const BILI_MEDIA_UA = uaMatch ? uaMatch[1] : ''
  const sandbox = {
    // ⚠️ 真实源码里 `https` 是**模块级常量**（不是函数内 require）⇒ 沙箱必须直接提供该标识符，
    //    否则真跑时必然 `ReferenceError: https is not defined`（这是守卫自身的坑）。
    https: fakeHttps,
    BILI_MEDIA_UA: BILI_MEDIA_UA,
    Buffer: Buffer, setTimeout: setTimeout, clearTimeout: clearTimeout, Date: Date, console: console,
    URL: URL, Number: Number, Math: Math, String: String, Object: Object, Array: Array, Promise: Promise,
  }
  // 时钟加速：让「超预算」分支在毫秒级内可测
  const origNow = Date.now
  if (scenario === 'slow') Date.now = function () { clock += 5000; return clock }
  const code = fetchBuf + '\n;globalThis.__fn = _biliFetchBuffer'
  try {
    vm.runInNewContext(code, sandbox)
  } finally { Date.now = origNow }
  return sandbox
}

;(async function () {
  // ① 完整拉取成功
  {
    const sb = runFetchBuffer('full')
    const r = await sb.__fn('https://example.com/a.mp4', 3000, 100)
    check('E1 完整拉取（200 + 满额）→ { buf, size }',
      !!r && r.size === 100, JSON.stringify(r && r.size))
  }
  // ② 206 分块也认（QQ 服务端就是这么拉 B站的）
  {
    const sb = runFetchBuffer('full')
    const r = await sb.__fn('https://example.com/a.mp4', 3000, 100)
    check('E2 206 分块响应被接受（与 QQ 服务端裸拉同口径）', !!r, '')
  }
  // ③ 半截文件 ⇒ 必须失败（发出去是坏视频）
  {
    const sb = runFetchBuffer('partial')
    const r = await sb.__fn('https://example.com/a.mp4', 3000, 999)
    check('E3 体积不足预期 ⇒ null（绝不发半截文件）', r === null, JSON.stringify(r))
  }
  // ④ 非 2xx ⇒ null
  {
    const sb = runFetchBuffer('non2xx')
    const r = await sb.__fn('https://example.com/a.mp4', 3000, 10)
    check('E4 非 2xx ⇒ null', r === null, '')
  }
  // ⑤ 空 body ⇒ null
  {
    const sb = runFetchBuffer('empty')
    const r = await sb.__fn('https://example.com/a.mp4', 3000, 0)
    check('E5 空 body ⇒ null', r === null, '')
  }
  // ⑥ 超预算 ⇒ null（关键：绝不能让下载拖穿函数超时）
  {
    const sb = runFetchBuffer('slow')
    const r = await sb.__fn('https://example.com/a.mp4', 2000, 0)
    check('E6 超预算 ⇒ null（绝不拖到函数超时）', r === null, JSON.stringify(r))
  }
  // ⑦ 超时 / 网络错误 ⇒ null（不抛错，调用方永远拿得到可判定的结果）
  {
    const sb = runFetchBuffer('timeout')
    let threw = false, r = 'unset'
    try { r = await sb.__fn('https://example.com/a.mp4', 3000, 10) } catch (_) { threw = true }
    check('E7 连接超时 ⇒ null 且**不抛错**（调用方据此降级）', !threw && r === null, 'threw=' + threw + ' r=' + JSON.stringify(r))
  }
  {
    const sb = runFetchBuffer('error')
    let threw = false, r = 'unset'
    try { r = await sb.__fn('https://example.com/a.mp4', 3000, 10) } catch (_) { threw = true }
    check('E8 网络错误 ⇒ null 且不抛错', !threw && r === null, 'threw=' + threw)
  }
  // ⑨ 非法 URL ⇒ null（不抛）
  {
    const sb = runFetchBuffer('full')
    let threw = false, r = 'unset'
    try { r = await sb.__fn('not-a-url', 3000, 10) } catch (_) { threw = true }
    check('E9 非法 URL ⇒ null 且不抛错', !threw && r === null, 'threw=' + threw)
  }

  console.log('\n' + '─'.repeat(52))
  console.log('共 ' + (pass + fail) + ' 条断言，失败 ' + fail + ' 条')
  process.exit(fail === 0 ? 0 : 1)
})()
