/**
 * 守卫：定时推送「内容构建预算 + 失败归因」契约
 * ─────────────────────────────────────────────────────────────
 * 固化自 2026-10-05 线上事故：**每日早报/午报定时推送整轮 6 个目标全失败**。
 *
 * 根因（三层，缺一层都查不出来）：
 *   ① `_taskBuildContent` 对「每日早报」是**按目标逐个**生成正文的（3 群 + 2 私聊 + 1 频道），
 *      而 weather / news / history 三个模块与目标无关，旧代码每次重抓一遍
 *      （早报最坏 3×(天气 10s + 新闻 20s) ≈ 90s；午报叠加「历史上的今天」4 源串行更久）
 *      ⇒ 远超 qq-bot-api 的 **25s 函数超时** ⇒ 函数被平台强杀（status 433）
 *      ⇒ **一个 item 都返回不了** ⇒ 6 个目标齐报「正文为空」。
 *      （现象可复现的指纹：只有含联网模块的早报/午报会整轮失败，纯本地词库的晚报从不失败。）
 *   ② 同一根因还命中「早报到期扫描」入口（遍历所有配置逐群生成），历史上一批 25s 超时即来自它。
 *   ③ 失败原因被**静默吞掉**：scheduler 只读 `payload.data.items`，不看 `ok:false`、不读每项 `error`
 *      ⇒ 真实的「函数超时 / 某模块取数失败」永远退化成笼统的「正文为空（内容生成失败）」。
 *
 * 因此本守卫锁四组契约：
 *   A 共享缓存（与目标无关的联网模块，一次构建只抓一次）
 *   B 联网硬上限（任何单模块都不得把构建拖过函数超时）
 *   C 失败归因（`ok:false` 与每项 `error` 必须被带进任务日志）
 *   D vm 真跑（_withBudget 的三条路径 + 两侧 failWhyOf 同口径）
 *
 * 运行：node scripts/verify-task-build-budget.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const API = P('cloudfunctions', 'qq-bot-api', 'index.js')
const SCH = P('cloudfunctions', 'qq-bot-scheduler', 'index.js')

const read = (p) => { const s = fs.readFileSync(p, 'utf8'); if (!s.trim()) throw new Error('空文件：' + p); return s }
const apiSrc = read(API)
const schSrc = read(SCH)

let pass = 0, fail = 0
function check (label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}
function section (t) { console.log('\n' + t) }

/* ── 工具：剥注释（字符串字面量 / 正则转义都要识别，否则注释里的「反面示例」会把守卫顶红）── */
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
// 从源码里取「函数或箭头常量」的整段（按花括号配平；识别字符串与注释）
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
// 取模块级常量（数字 / 字符串数组）
function constNumber (src, name) {
  const m = new RegExp('const\\s+' + name + '\\s*=\\s*([0-9_]+)').exec(src)
  return m ? Number(m[1].replace(/_/g, '')) : NaN
}
function constArray (src, name) {
  const m = new RegExp('const\\s+' + name + '\\s*=\\s*(\\[[^\\]]*\\])').exec(src)
  if (!m) return null
  // ⚠️ 源码里是单引号数组，JSON.parse 会抛（守卫自身的坑：提取器必须能读 JS 字面量，不是 JSON）
  try { return vm.runInNewContext(m[1]) } catch (e) { return null }
}

const apiCode = stripComments(apiSrc)
const schCode = stripComments(schSrc)

/* ════════════════════════════════════════════════════
 * A. 共享缓存：与目标无关的联网模块，一次构建只抓一次
 * ════════════════════════════════════════════════════ */
section('=== A. 共享缓存（一次构建只抓一次）===')
const dailyModules = extractFn(apiSrc, '_dailyModules')
check('A0 提取到 _dailyModules（提取数 > 0，防「提取失败 ⇒ 断言假绿」）', dailyModules.length > 500, 'len=' + dailyModules.length)
check('A1 _dailyModules 从 opts.shared 取缓存对象', /opts\s*&&\s*opts\.shared/.test(dailyModules))
check('A2 缓存的是 **Promise**（并发也只发一次请求），不是已解析的值',
  /shared\[key\]\s*=\s*p\b/.test(dailyModules) || /=\s*p\s*$/.test(dailyModules), '')
check('A3 命中缓存直接复用（hasOwnProperty 判定，防 false 值被当成未命中）',
  /hasOwnProperty\.call\(shared,\s*key\)/.test(dailyModules))
check('A4 weather 走缓存入口（不再直接 await _dailyWeather）',
  /netGet\(\s*'weather\|'/.test(dailyModules) && !/out\.weather\s*=\s*await\s+_dailyWeather/.test(dailyModules))
check('A5 weather 缓存键**含城市**（不同城市不能串）', /'weather\|'\s*\+\s*\(city/.test(dailyModules))
check('A6 news 走缓存入口', /netGet\(\s*'news'/.test(dailyModules) && !/out\.news\s*=\s*await\s+_dailyFetchNews\(\)/.test(dailyModules))
check('A7 history 走缓存入口', /netGet\(\s*'history'/.test(dailyModules) && !/await\s+_dailyFetchHistory\(bj\)/.test(dailyModules))

const dailyBuild = extractFn(apiSrc, '_dailyBuild')
check('A8 _dailyBuild 把 cfg.shared 透传给 _dailyModules',
  /_dailyModules\([^)]*shared:\s*cfg\.shared/.test(dailyBuild))

// dailyReport 分支：必须**同一个**缓存对象同时喂给「群循环」与「无群上下文版」
const dg = extractFn(apiSrc, '_taskBuildDailyNoGroup')
check('A9 _taskBuildDailyNoGroup 接收第 4 个参数 shared 并透传',
  /_taskBuildDailyNoGroup\s*\([^)]*shared\s*\)/.test(apiCode) && /shared:\s*shared\s*\|\|\s*null/.test(dg))
const buildContent = extractFn(apiSrc, '_taskBuildContent')
check('A10 _taskBuildContent 提取成功', buildContent.length > 1000, 'len=' + buildContent.length)
const dailyBranch = buildContent.slice(buildContent.indexOf("src.type === 'dailyReport'"), buildContent.indexOf("src.type === 'song'"))
check('A11 dailyReport 分支创建了 dailyShared 缓存', /const\s+dailyShared\s*=\s*\{\}/.test(dailyBranch))
check('A12 群循环的 _dailyBuild 传了 shared: dailyShared',
  /_dailyBuild\([^)]*shared:\s*dailyShared/.test(dailyBranch), '')
check('A13 「无群上下文版」复用**同一个** dailyShared（不是各建一份）',
  /_taskBuildDailyNoGroup\([^)]*dailyShared\s*\)/.test(dailyBranch), '')
// 🚨 漏一处就等于没缓存 ⇒ 逐个调用点核对「凡是带联网模块的批量生成，都要带 shared」
const calls = (buildContent.match(/_dailyBuild\(/g) || []).length
const callsWithShared = (buildContent.match(/_dailyBuild\([\s\S]{0,400}?shared:\s*dailyShared/g) || []).length
check('A14 _taskBuildContent 内所有 _dailyBuild 调用都带 shared（' + callsWithShared + '/' + calls + '）',
  calls > 0 && calls === callsWithShared, '未带 shared 的调用 ⇒ 该目标会重抓一遍联网内容')

// 另外三个批量入口（到期扫描 / 客户端自检 / 生成预览）
const runSch = extractFn(apiSrc, 'handleDailyReportRunScheduled')
check('A15 handleDailyReportRunScheduled 只建**一份**共享缓存（在配置循环之外）',
  (runSch.match(/const\s+sharedDaily\s*=\s*\{\}/g) || []).length === 1 &&
  runSch.indexOf('const sharedDaily = {}') < runSch.indexOf('for (const raw of'),
  '在循环内建缓存 ⇒ 每个群仍各抓一遍，等于没修')
check('A16 handleDailyReportRunScheduled 的 _dailyBuild 传了 shared',
  /label:\s*_periodReportLabel\(period\),\s*shared:\s*sharedDaily/.test(runSch))
const autoChk = extractFn(apiSrc, 'handleDailyReportAutoCheck')
check('A17 handleDailyReportAutoCheck 也共用一份缓存',
  (autoChk.match(/const\s+sharedDaily\s*=\s*\{\}/g) || []).length === 1 && /shared:\s*sharedDaily/.test(autoChk))
const genFn = extractFn(apiSrc, 'handleDailyReportGenerate')
check('A18 handleDailyReportGenerate 两次生成共用一份缓存',
  (genFn.match(/const\s+sharedDaily\s*=\s*\{\}/g) || []).length === 1 &&
  (genFn.match(/shared:\s*sharedDaily/g) || []).length === 2)

/* ════════════════════════════════════════════════════
 * B. 联网硬上限：任何单模块都不得把构建拖过函数超时
 * ════════════════════════════════════════════════ */
section('=== B. 联网硬上限 ===')
const withBudget = extractFn(apiSrc, '_withBudget')
check('B0 提取到 _withBudget', withBudget.length > 100, 'len=' + withBudget.length)
check('B1 _withBudget 到点**回落 fallback、不抛错**（构建期没有「失败重试」语义）',
  /resolve\(fallback\)/.test(withBudget) && !/reject/.test(withBudget))
check('B2 _withBudget 结束后 clearTimeout（不留悬挂定时器）', /clearTimeout\(timer\)/.test(withBudget))
const weatherMs = constNumber(apiSrc, 'DAILY_WEATHER_TIMEOUT_MS')
const newsMs = constNumber(apiSrc, 'DAILY_NEWS_TIMEOUT_MS')
const histMs = constNumber(apiSrc, 'DAILY_HISTORY_TIMEOUT_MS')
const histSrcMs = constNumber(apiSrc, 'DAILY_HISTORY_SRC_TIMEOUT_MS')
check('B3 三个联网上限常量都取到值',
  [weatherMs, newsMs, histMs, histSrcMs].every(n => Number.isFinite(n) && n > 0),
  JSON.stringify({ weatherMs, newsMs, histMs, histSrcMs }))
const fetchWeather = extractFn(apiSrc, '_dailyFetchWeather')
check('B4 天气请求用了显式上限常量（不再是裸 10000）',
  /DAILY_WEATHER_TIMEOUT_MS/.test(fetchWeather))
const fetchNews = extractFn(apiSrc, '_dailyFetchNews')
check('B5 新闻整体走 _withBudget（微博/知乎并列最坏原本 20s）',
  /_withBudget\([\s\S]{0,200}?DAILY_NEWS_TIMEOUT_MS/.test(fetchNews))
check('B6 新闻被限流/超时后仍回落本地池（诚实降级，不编内容）',
  /Array\.isArray\(pair\)\s*\?\s*pair\s*:\s*\[\]/.test(fetchNews) && /_NEWS_POOL/.test(fetchNews))
const fetchHist = extractFn(apiSrc, '_dailyFetchHistory')
check('B7 「历史上的今天」有**总预算**（4 源串行原本最坏 40s）',
  /DAILY_HISTORY_TIMEOUT_MS/.test(fetchHist) && /histDeadline/.test(fetchHist))
check('B8 预算耗尽即停止发起新请求（不是发完再丢结果）',
  /left\s*<=\s*200[\s\S]{0,20}break/.test(fetchHist))
check('B9 单源也各自带上限（min(单源上限, 剩余预算)）',
  /Math\.min\(DAILY_HISTORY_SRC_TIMEOUT_MS,\s*left\)/.test(fetchHist))
// 预算算术：天气 + 联网模块最坏 + 余量 必须 < 函数超时 25s
const FN_TIMEOUT_MS = 25000
const worst = weatherMs + Math.max(newsMs, histMs)
check('B10 最坏联网耗时 ' + worst + 'ms + 余量 < 函数超时 ' + FN_TIMEOUT_MS + 'ms（余量 ≥ 8s）',
  worst + 8000 < FN_TIMEOUT_MS, '改大上限前先重算这条不等式，否则函数会被 25s 强杀')
check('B11 单源上限不大于总预算（否则总预算形同虚设）', histSrcMs <= histMs)

/* ════════════════════════════════════════════════════
 * C. 失败归因：构建原因必须进得了任务日志
 * ════════════════════════════════════════════════ */
section('=== C. 失败归因 ===')
check('C1 scheduler 读取 api 的 ok:false 信封（旧代码只看 data.items ⇒ 原因被吞）',
  /payload\.ok\s*===\s*false/.test(schCode) && /buildError\s*=\s*String\(payload\.message/.test(schCode))
check('C2 scheduler 收集每个目标的构建错误 item.error',
  /itemErrors\[tid\]\s*=\s*String\(it\.error\)/.test(schCode))
check('C3 scheduler 三处失败记录都改用 failWhyOf（群/私聊/频道）',
  (schCode.match(/failWhyOf\((gid|uid|cid),\s*errMsg\)/g) || []).length === 3,
  '数量=' + (schCode.match(/failWhyOf\((gid|uid|cid),\s*errMsg\)/g) || []).length)
check('C4 旧写法（errMsg 优先于 buildError）彻底消失',
  !/const\s+why\s*=\s*errMsg\s*\|\|\s*\(\(isBuilt\s*&&\s*buildError\)/.test(schCode))
check('C5 scheduler 的 failWhyOf 在有构建原因时让位于笼统的「正文为空」',
  /genericEmpty[\s\S]{0,200}?itemErr[\s\S]{0,80}?内容生成失败/.test(schCode))
check('C6 api 侧「立即执行」同样有 failWhyOf，且三处都用上',
  /const\s+failWhyOf\s*=/.test(apiCode) &&
  /failWhyOf\(it,\s*errMsg\)/.test(apiCode) && /failWhyOf\(builtItem,\s*errMsg\)/.test(apiCode) &&
  (apiCode.match(/failWhyOf\((it|builtItem),\s*errMsg\)/g) || []).length >= 3)
check('C7 api 不再把 errMsg 直接丢给 _taskErrReason（旧写法）',
  !/_taskErrReason\(errMsg\s*\|\|\s*'未知错误'/.test(apiCode))
// 两侧「笼统说法」标记表必须同口径（两云函数不互 require）
const apiMarks = constArray(apiSrc, 'EMPTY_CONTENT_MARKS')
const schMarks = constArray(schSrc, 'EMPTY_CONTENT_MARKS')
check('C8 两侧 EMPTY_CONTENT_MARKS 都存在且逐项一致（跨函数同口径）',
  Array.isArray(apiMarks) && Array.isArray(schMarks) && apiMarks.join('|') === schMarks.join('|'),
  JSON.stringify({ apiMarks, schMarks }))
check('C9 标记表覆盖「正文为空」与「频道形态缺失」两种笼统说法',
  Array.isArray(apiMarks) && apiMarks.indexOf('正文为空') >= 0 && apiMarks.some(m => m.indexOf('频道推送形态缺失') >= 0))

/* ════════════════════════════════════════════════════
 * D. vm 真跑：_withBudget 三条路径 + 两侧 failWhyOf 同口径
 * ════════════════════════════════════════════════ */
section('=== D. vm 真跑 ===')
function makeCtx () {
  const c = vm.createContext({ console: { log () {}, warn () {}, error () {} }, setTimeout, clearTimeout, Promise, JSON, String, Object, Array, Math, Number })
  return c
}
;(async function () {
  // D1 _withBudget：正常返回 / 超时回落 / 抛错回落
  const ctx = makeCtx()
  vm.runInContext(withBudget + '\nglobalThis.__wb = _withBudget', ctx)
  const wb = vm.runInContext('__wb', ctx)
  const fast = await wb(Promise.resolve('VALUE'), 200, 'FALLBACK')
  check('D1 _withBudget 未超时 ⇒ 原值', fast === 'VALUE', String(fast))
  const slow = await wb(new Promise(() => {}), 120, 'FALLBACK')
  check('D2 _withBudget 超时 ⇒ 回落 fallback（不抛错）', slow === 'FALLBACK', String(slow))
  const boom = await wb(Promise.reject(new Error('boom')), 200, 'FALLBACK')
  check('D3 _withBudget 内部抛错 ⇒ 同样回落 fallback', boom === 'FALLBACK', String(boom))

  // D4 两侧 failWhyOf 同口径：同一张用例表，两边输出必须一致
  const schFn = extractFn(schSrc, 'failWhyOf')   // (tid, errMsg)，闭包 itemErrors / isBuilt / buildError
  const apiFn = extractFn(apiSrc, 'failWhyOf')   // (it, errMsg)，闭包 EMPTY_CONTENT_MARKS
  check('D4 两侧 failWhyOf 都提取到（防提取失败 ⇒ 后面断言假绿）',
    schFn.length > 80 && apiFn.length > 80, 'sch=' + schFn.length + ' api=' + apiFn.length)
  const mk = (src, marks) => {
    const c = makeCtx()
    vm.runInContext('const EMPTY_CONTENT_MARKS = ' + JSON.stringify(marks) + ';', c)
    vm.runInContext(src + '\nglobalThis.__f = failWhyOf;', c)
    return vm.runInContext('__f', c)
  }
  const cases = [
    { name: '构建有错 + 投递报「正文为空」⇒ 露出构建原因', itemError: '天气接口超时', errMsg: '正文为空（内容生成失败）', want: '内容生成失败: 天气接口超时' },
    { name: '构建有错 + 投递报「频道形态缺失」⇒ 露出构建原因', itemError: '无法确定该子频道类型（未同步）', errMsg: 'chan: 频道推送形态缺失（内容未构建成功），请检查订阅源配置后重跑', want: '内容生成失败: 无法确定该子频道类型（未同步）' },
    { name: '无构建错 + 投递报「正文为空」⇒ 保持原文（不编原因）', itemError: '', errMsg: '正文为空（内容生成失败）', want: '正文为空（内容生成失败）' },
    { name: '无构建错 + 真实发送错误 ⇒ 原样透传（不被构建信息顶掉）', itemError: '', errMsg: '主动消息失败, 无权限', want: '主动消息失败, 无权限' },
    { name: 'errMsg 为空 + 有构建错 ⇒ 露出构建原因', itemError: '选歌失败', errMsg: '', want: '内容生成失败: 选歌失败' },
    { name: 'errMsg 为空 + 无构建错 ⇒ 兜底「正文为空」', itemError: '', errMsg: '', want: '正文为空' }
  ]
  // scheduler 版：itemErrors 以 tid 为键（用例统一用 'T'），isBuilt=true 且 buildError 有值用于第 7 例
  const mkSch = (itemError, buildError) => {
    const c = makeCtx()
    vm.runInContext('const EMPTY_CONTENT_MARKS = ' + JSON.stringify(apiMarks || []) + ';', c)
    vm.runInContext('const itemErrors = ' + JSON.stringify(itemError ? { T: itemError } : {}) + ';', c)
    vm.runInContext('const isBuilt = true;', c)
    vm.runInContext('const buildError = ' + JSON.stringify(buildError || '') + ';', c)
    vm.runInContext(schFn + '\nglobalThis.__f = failWhyOf;', c)
    return vm.runInContext('__f', c)
  }
  const mkApi = (itemError) => mk(apiFn, apiMarks || [])
  let sameCount = 0
  for (const c of cases) {
    const a = mkApi(c.itemError)({ error: c.itemError }, c.errMsg)
    const b = mkSch(c.itemError, '')('T', c.errMsg)
    if (a === c.want && b === c.want) sameCount++
    else console.log('     ↳ 用例不合：' + c.name + ' | api=' + JSON.stringify(a) + ' sch=' + JSON.stringify(b) + ' want=' + JSON.stringify(c.want))
  }
  check('D5 六条归因用例在两侧**都**命中预期（' + sameCount + '/' + cases.length + '）', sameCount === cases.length)
  // 构建整体失败（无 per-item 错）时，scheduler 必须用 buildError（api 该场景由异常路径覆盖）
  const overall = mkSch('', '生成推送内容失败: 天气接口超时')('T', '正文为空（内容生成失败）')
  check('D6 构建整体失败 ⇒ 用 buildError 归因（不再是笼统「正文为空」）',
    overall.indexOf('天气接口超时') >= 0, overall)

  // D7 共享缓存的核心语义：**同一 key 只发一次请求**（把 netGet 从 _dailyModules 里抠出来真跑）
  const netGetSrc = extractFn(dailyModules, 'netGet')
  check('D7 提取到 netGet 闭包（防提取失败 ⇒ 假绿）', netGetSrc.length > 80, 'len=' + netGetSrc.length)
  const runNetGet = () => {
    const c = makeCtx()
    vm.runInContext('const shared = {};', c)
    vm.runInContext(netGetSrc + '\nglobalThis.__n = netGet;', c)
    return vm.runInContext('__n', c)
  }
  const n1 = runNetGet()
  let calls = 0
  const mkFetch = (v) => () => { calls++; return Promise.resolve(v) }
  const [r1, r2, r3] = await Promise.all([n1('k', mkFetch('V'), null), n1('k', mkFetch('V'), null), n1('k', mkFetch('V'), null)])
  check('D8 同一 key 并发三次 ⇒ 底层只调用 1 次（这就是 3 群变 1 群的关键）',
    calls === 1 && r1 === 'V' && r2 === 'V' && r3 === 'V', 'calls=' + calls)
  const n2 = runNetGet()
  let calls2 = 0
  await n2('a', () => { calls2++; return Promise.resolve(1) }, null)
  await n2('b', () => { calls2++; return Promise.resolve(2) }, null)
  await n2('a', () => { calls2++; return Promise.resolve(9) }, null)
  check('D9 不同 key 各自缓存（a 命中缓存不重跑，b 独立）', calls2 === 2, 'calls2=' + calls2)
  const n3 = runNetGet()
  let calls3 = 0
  const zero = await n3('zero', () => { calls3++; return Promise.resolve(0) }, null)
  const zero2 = await n3('zero', () => { calls3++; return Promise.resolve(0) }, null)
  check('D10 缓存值「假值」（0 / false / 空串）也算命中，不会被重复请求',
    zero === 0 && zero2 === 0 && calls3 === 1, 'calls3=' + calls3)
  const n4 = runNetGet()
  let calls4 = 0
  const bad = await n4('bad', () => { calls4++; return Promise.reject(new Error('x')) }, 'FB')
  const bad2 = await n4('bad', () => { calls4++; return Promise.resolve('OK') }, 'FB')
  check('D12 取数抛错 ⇒ 回落 fallback，且**整个构建内只尝试一次**（失败也进缓存：' +
    '否则 3 个群各重试一遍，等于把超时风险原样乘回去）',
    bad === 'FB' && bad2 === 'FB' && calls4 === 1, JSON.stringify({ bad, bad2, calls4 }))

  /* ── 输出 ── */
  console.log('\n' + '─'.repeat(56))
  console.log('通过 ' + pass + ' / ' + (pass + fail) + (fail ? '（❌ ' + fail + ' 项未通过）' : ''))
  process.exit(fail ? 1 : 0)
})()
