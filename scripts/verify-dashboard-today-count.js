// 定点断言：仪表盘「今日消息 / 今日命令」—— 数字必须与点开的明细弹窗同源同口径。
//
// 用法：node scripts/verify-dashboard-today-count.js
//
// 为什么必须自动化（2026-10-20 线上真实故障）：
//   症状：卡片显示「今日消息 8 条 / 今日命令 3 次」，点开弹窗却是空的 —— 用户原话
//         「显示数量，但是点击，并没有实际的数量」。
//   根因（两套口径 + 一处缺失的日期）：
//     ① 卡片数字读 dashboard_stats 快照的 todayMessages/todayCommands；
//     ② 这两个字段只在 webhook 收到事件时（markOnline）才跨日重置；
//     ③ 于是「今天零事件」的机器人，数字会永久停在**最后一次有事件那天**。
//        线上实证：botAppId=1905499045 的文档 ts 停在 2026-09-06、
//        todayMessages=8 / todayCommands=3 —— 与截图上的 8/3 完全一致；
//     ④ 而明细弹窗严格按「今日 0 点起」查 bot_logs ⇒ 0 条 ⇒ 空。
//   修复三件套（缺任何一件都会复发）：
//     A. webhook 写侧：计数器带 statsDate 日期键；跨日时两个计数器一起归零（自愈，
//        不依赖心跳）；markOnline 的跨日判定以 statsDate 为权威。
//     B. api 读侧：overview 改为与 handleDashboardMessages 完全相同的日志实时统计
//        （主值），计数器仅作带日期校验的兜底 —— 宁可显示 0，不显示别的日期的数字。
//     C. 前端：降级/截断时如实标注，正常态不打扰。
//
// 本脚本**从真实源码提取函数体真跑**（不是复制一份来测），并对源码做防漂移断言。
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const API_IDX = path.join(ROOT, 'cloudfunctions', 'qq-bot-api', 'index.js')
const WEBHOOK = path.join(ROOT, 'cloudfunctions', 'qq-bot-webhook', 'index.js')
const MP_JS = path.join(ROOT, 'miniprogram', 'pages', 'dashboard', 'dashboard.js')
const MP_WXML = path.join(ROOT, 'miniprogram', 'pages', 'dashboard', 'dashboard.wxml')
const MP_WXSS = path.join(ROOT, 'miniprogram', 'pages', 'dashboard', 'dashboard.wxss')

let failures = 0
function check(cond, label) {
  if (cond) { console.log('  OK   ' + label); return true }
  console.log('  FAIL ' + label); failures++; return false
}
function read(p) { return fs.readFileSync(p, 'utf8') }

// 括号配平提取函数体。⚠️ 必须锚 `function NAME(`：路由表里的
//   `case 'dashboard/overview': return await handleDashboardOverview(event)`
// 会被「首个匹配」的普通提取器抢走，拿到的只是一行路由而非函数体。
function extractBlock(src, name) {
  const re = new RegExp('(?:^|\\n)((?:async\\s+)?function\\s+' + name + '\\s*\\()')
  const m = re.exec(src)
  if (!m) throw new Error('未能从源码提取 ' + name + '（改动了函数定义格式？）')
  const open = src.indexOf('{', m.index + m[1].length)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return src.slice(m.index, i + 1)
    }
  }
  throw new Error('函数 ' + name + ' 括号不闭合')
}

// 断言前先剥行注释：本模块注释里大量解释「旧写法/为什么不能用」，
// 不剥会把解释性文字当成违规命中（既有教训，见 verify-no-dead-cols.js）。
const stripComments = (s) => s.replace(/^[ \t]*\/\/.*$/gm, '')

// 子串计数（用于「至少出现 N 次」这类断言）
const count = (s, sub) => s.split(sub).length - 1

function main() {
  const apiSrc = read(API_IDX)
  const whSrc = read(WEBHOOK)
  const mpJs = read(MP_JS)
  const mpWxml = read(MP_WXML)
  const mpWxss = read(MP_WXSS)

  // ═══════════════════════════════════════════════════════════
  console.log('\n═══ A. webhook 写侧：计数器必须带日期键，跨日必须自愈归零 ═══')
  // ═══════════════════════════════════════════════════════════

  let whKeyFn = '', whIncFn = '', whMarkFn = ''
  try {
    whKeyFn = stripComments(extractBlock(whSrc, '_bjTodayKey'))
    whIncFn = stripComments(extractBlock(whSrc, '_incDash'))
    whMarkFn = stripComments(extractBlock(whSrc, 'markOnline'))
  } catch (e) {
    check(false, 'A0 源码提取失败: ' + e.message)
  }

  check(!!whKeyFn, 'A1 `_bjTodayKey` 函数已定义（日期键是修复的地基）')
  check(/8\s*\*\s*60/.test(whKeyFn) && /getTimezoneOffset/.test(whKeyFn),
    'A2 `_bjTodayKey` 按东八区推导（含 `8 * 60` + `getTimezoneOffset`），不依赖运行时 TZ')
  check(/getFullYear\(\)/.test(whKeyFn) && /getMonth\(\)\s*\+\s*1/.test(whKeyFn) && /getDate\(\)/.test(whKeyFn),
    'A3 日期键格式为 YYYY-MM-DD（年/月+1/日 三段齐全）')
  // 自证：`_bjTodayKey` 体内不含 statsDate（证明提取到的是真函数体，不是别处片段）
  check(!/statsDate/.test(whKeyFn), 'A4 自证：`_bjTodayKey` 体内不含 statsDate（提取锚点有效）')

  check(/_bjTodayKey\(\)/.test(whIncFn), 'A5 `_incDash` 调用 `_bjTodayKey()` 取当天日期键')
  check(count(whIncFn, 'statsDate') >= 2,
    'A6 `_incDash` 在两处都写 statsDate（同日 inc + 跨日 seed），实测出现 ' + count(whIncFn, 'statsDate') + ' 次')
  check(/todayMessages:\s*0/.test(whIncFn) && /todayCommands:\s*0/.test(whIncFn),
    'A7 跨日时**两个**计数器一起归零（只清一个会让另一个继续带昨天的值）')
  check(/seed\[field\]\s*=\s*by/.test(whIncFn),
    'A8 跨日 seed 仍记本次这一次（seed[field] = by），不是把这次也清零')
  check(/db\.command\.inc\(by\)/.test(whIncFn), 'A9 同日分支保留原子递增 inc(by)（并发安全未被破坏）')
  check(/statsDate:\s*todayKey/.test(whIncFn), 'A10 statsDate 取值为 todayKey（不是别的变量/字面量）')
  check(/todayMessages:\s*0,\s*todayCommands:\s*0,\s*statsDate:\s*todayKey/.test(whIncFn.replace(/\s+/g, ' ')),
    'A11 跨日 seed 三件套同批写入（todayMessages/todayCommands/statsDate）')

  check(/statsDate:\s*todayKey/.test(whMarkFn), 'A12 `markOnline` 的 patch 写 statsDate（否则读侧永远无法校验）')
  check(/prevKey/.test(whMarkFn) && /prevKey\s*!==\s*todayKey/.test(whMarkFn),
    'A13 `markOnline` 跨日判定以 statsDate 为权威（prevKey !== todayKey）')
  check(/String\(prev\.statsDate/.test(whMarkFn), 'A14 从快照读取既有 statsDate（String 归一，防 Date/数字形态）')
  check(/const todayKey = _bjTodayKey\(\)/.test(whMarkFn), 'A15 `markOnline` 体内取当天日期键')
  // 自证：markOnline 体内必须真的调用了 _bjTodayKey —— 否则 A12 的 todayKey 是自由变量
  check(count(whMarkFn, '_bjTodayKey()') >= 1, 'A16 自证：`markOnline` 真调用了 `_bjTodayKey()`（todayKey 不是自由变量）')

  // ═══════════════════════════════════════════════════════════
  console.log('\n═══ B. api 读侧：卡片数字必须与明细同源，计数器回退必须校验日期 ═══')
  // ═══════════════════════════════════════════════════════════

  let apiKeyFn = '', apiCountsFn = '', ovFn = ''
  try {
    apiKeyFn = stripComments(extractBlock(apiSrc, '_bjTodayKey'))
    apiCountsFn = stripComments(extractBlock(apiSrc, '_todayCountsOf'))
    ovFn = stripComments(extractBlock(apiSrc, 'handleDashboardOverview'))
  } catch (e) {
    check(false, 'B0 源码提取失败: ' + e.message)
  }

  check(!!apiKeyFn, 'B1 api 侧 `_bjTodayKey` 已定义')
  // api 侧的时区推导在 _bjNow 里（日期键复用它，才能与「今日 0 点」严格同源）。
  // ⚠️ 断言若只扫 _bjTodayKey 会误红 —— 这里必须分别锁「复用」与「推导」两件事。
  const apiBjNowFn = stripComments(extractBlock(apiSrc, '_bjNow'))
  check(/_bjNow\(\)/.test(apiKeyFn), 'B2 api 侧 `_bjTodayKey` 复用 `_bjNow()`（与 `_bjDayStartMs` 同源）')
  check(/8\s*\*\s*60/.test(apiBjNowFn) && /getTimezoneOffset/.test(apiBjNowFn),
    'B2b `_bjNow` 按东八区推导（含 `8 * 60` + `getTimezoneOffset`），与 webhook 侧同一口径')

  check(!!apiCountsFn, 'B3 `_todayCountsOf` 已定义（带日期校验的取数唯一入口）')
  check(/statsDate/.test(apiCountsFn) && /===\s*key/.test(apiCountsFn),
    'B4 `_todayCountsOf` 用 statsDate === 今天 判定 fresh')
  check(/fresh\s*\?\s*\(Number\(stats\.todayMessages\)\s*\|\|\s*0\)\s*:\s*0/.test(apiCountsFn.replace(/\s+/g, ' ')),
    'B5 fresh 才取 todayMessages，否则归零')
  check(/fresh\s*\?\s*\(Number\(stats\.todayCommands\)\s*\|\|\s*0\)\s*:\s*0/.test(apiCountsFn.replace(/\s+/g, ' ')),
    'B6 fresh 才取 todayCommands，否则归零')

  check(/_todayCountsOf\(stats\)/.test(ovFn), 'B7 overview 用 `_todayCountsOf(stats)` 做计数器兜底')
  check(/_parseMsgLogLine\(/.test(ovFn), 'B8 overview 内含日志行解析（与明细弹窗同一个解析器）')
  check(/_cmdNameOf\(/.test(ovFn), 'B9 overview 内按「正文以 / 开头」判命令（与计数器同口径）')
  check(/_createTime:\s*_\.gte\(new Date\(dayStartMs\)\)/.test(ovFn),
    'B10 今日窗口用 `_createTime >= 今日0点`（命中索引 + 与明细弹窗同一取数姿势）')
  check(/limit\(1000\)/.test(ovFn), 'B11 单次读取上限 1000（与明细弹窗一致）')
  check(/truncated:\s*rows\.length\s*>=\s*1000/.test(ovFn), 'B12 触顶如实上报 truncated')
  check(/source:\s*todayRes\s*\?\s*'logs'/.test(ovFn), 'B13 数据来源标记为 logs（正常态）')
  check(/todaySource:\s*todayCounts\.source/.test(ovFn), 'B14 result 返回 todaySource（供前端如实标注）')
  check(/todayTruncated:\s*todayCounts\.truncated/.test(ovFn), 'B15 result 返回 todayTruncated')
  // 否定断言：旧的「直读快照」写法必须彻底消失
  check(!/todayMessages:\s*stats\.todayMessages\s*\|\|\s*0/.test(ovFn),
    'B16 overview 不再直读 `stats.todayMessages`（陈旧数字的源头）')
  check(!/\(ownStats\.todayMessages\s*\|\|\s*0\)/.test(ovFn),
    'B17 overview 不再直读 `ownStats.todayMessages`')
  // 自证：合成一段旧代码，证明 B16/B17 的探测器不是恒 true（正则写错会假绿）
  // ⚠️ probe 必须**逐字复刻旧写法**（含 ownStats 那处的括号），否则测的是另一条正则。
  const legacyProbe = 'mode: "webhook", todayMessages: stats.todayMessages || 0, ' +
    'todayCommands: ownStats ? (ownStats.todayMessages || 0) : 0'
  check(/todayMessages:\s*stats\.todayMessages\s*\|\|\s*0/.test(legacyProbe) &&
    /\(ownStats\.todayMessages\s*\|\|\s*0\)/.test(legacyProbe),
    'B18 自证：B16/B17 的探测器对合成旧代码真能命中（防恒绿）')

  // 日报同口径（同一 bug 在日报复现 = 把陈旧数字发到群里）
  const reportBlock = (() => {
    const i = apiSrc.indexOf('📈 今日数据')
    return i < 0 ? '' : stripComments(apiSrc.slice(i - 200, i + 1200))
  })()
  check(/_todayCountsOf\(stats\)/.test(reportBlock), 'B19 日报也用 `_todayCountsOf(stats)`（不把旧日期数字发进群）')
  check(/\$\{_tc\.msgs\}/.test(reportBlock) && /\$\{_tc\.cmds\}/.test(reportBlock),
    'B20 日报消息/命令取 `_tc.msgs` / `_tc.cmds`')
  check(!/stats\.todayMessages\s*\|\|\s*0/.test(reportBlock), 'B21 日报不再直读 `stats.todayMessages`')

  // ═══════════════════════════════════════════════════════════
  console.log('\n═══ C. vm 真跑 `_todayCountsOf`：日期不符必须归零 ═══')
  // ═══════════════════════════════════════════════════════════

  const apiFnSrc = [extractBlock(apiSrc, '_bjNow'), extractBlock(apiSrc, '_bjTodayKey'),
    extractBlock(apiSrc, '_todayCountsOf')].join('\n')
  const apiCtx = vm.createContext({ console })
  vm.runInContext(apiFnSrc, apiCtx, { filename: 'api-today-counts.js' })
  const realToday = vm.runInContext('_bjTodayKey()', apiCtx)

  const callCounts = (stats) => {
    apiCtx.__arg = stats || null
    return vm.runInContext('_todayCountsOf(__arg)', apiCtx)
  }

  const todayStats = { statsDate: realToday, todayMessages: 8, todayCommands: 3 }
  const c1 = callCounts(todayStats)
  check(c1.msgs === 8 && c1.cmds === 3 && c1.fresh === true,
    'C1 statsDate=今天 ⇒ 原样取 8 条 / 3 次（fresh=true）')
  check(c1.date === realToday, 'C2 回传 date === 今天（前端可展示数据日期）')

  const c2 = callCounts({ statsDate: '2026-09-06', todayMessages: 8, todayCommands: 3 })
  check(c2.msgs === 0 && c2.cmds === 0 && c2.fresh === false,
    'C3 statsDate=2026-09-06（线上实证的陈旧值）⇒ 归零，不再冒充「今日」')
  check(c2.date === '2026-09-06', 'C4 非 fresh 时仍回传真实日期（便于排查，不伪造）')

  const c3 = callCounts({ todayMessages: 99, todayCommands: 99 })
  check(c3.msgs === 0 && c3.cmds === 0 && c3.fresh === false,
    'C5 缺 statsDate（升级前的历史快照）⇒ 归零，宁可显示 0 也不显示未知日期数字')

  const c4 = callCounts({ statsDate: realToday, todayMessages: '5', todayCommands: '2' })
  check(c4.msgs === 5 && c4.cmds === 2, 'C6 字符串型计数（云端可能序列化成串）⇒ Number 归一')

  const c5 = callCounts({ statsDate: realToday })
  check(c5.msgs === 0 && c5.cmds === 0, 'C7 字段缺失 ⇒ 0，不产生 NaN')

  const c6 = callCounts(null)
  check(c6.msgs === 0 && c6.cmds === 0 && c6.fresh === false, 'C8 传 null ⇒ 0/0，不抛错')

  // 自证：C1 与 C3 结果必须不同 —— 否则说明「日期校验」根本没起作用（恒绿）
  check(c1.msgs !== c2.msgs && c1.fresh !== c2.fresh,
    'C9 自证：同数据/不同日期得到不同结果（日期校验真实生效，非恒绿）')

  // ═══════════════════════════════════════════════════════════
  console.log('\n═══ D. vm 真跑 `_incDash`：跨日必须两计数器一起归零 ═══')
  // ═══════════════════════════════════════════════════════════

  const whFnSrc = [extractBlock(whSrc, '_bjTodayKey'), extractBlock(whSrc, '_incDash')].join('\n')

  function runIncDash(doc, field) {
    const captured = { updates: [], adds: [] }
    const chain = {
      where: () => chain,
      limit: () => chain,
      get: async () => ({ data: doc ? [doc] : [] })
    }
    const sandbox = {
      console,
      COL_DASHBOARD: 'dashboard_stats',
      _log: () => {},
      db: {
        collection: () => ({
          where: () => chain,
          doc: (id) => ({
            update: async (arg) => { captured.updates.push({ id, data: arg.data }); return {} }
          }),
          add: async (arg) => { captured.adds.push(arg.data); return {} }
        }),
        command: { inc: (n) => ({ __inc: n }) }
      }
    }
    const ctx = vm.createContext(sandbox)
    vm.runInContext(whFnSrc, ctx, { filename: 'webhook-incdash.js' })
    ctx.__doc = doc
    ctx.__field = field
    // _incDash 是 async ⇒ 必须 await，否则断言在写入前就跑完了
    return vm.runInContext('_incDash(__field, 1, "abc123").then(() => 1)', ctx).then(() => captured)
  }

  const todayKey = (() => {
    const ctx = vm.createContext({ console })
    vm.runInContext(extractBlock(whSrc, '_bjTodayKey'), ctx, { filename: 'wh-key.js' })
    return vm.runInContext('_bjTodayKey()', ctx)
  })()

  return (async () => {
    // 场景 1：文档属于昨天（线上实证的 1905499045 形态）⇒ 应写「两计数器归零 + 本次 by」
    const stale = await runIncDash({ _id: 'd1', statsDate: '2026-09-06', todayMessages: 8, todayCommands: 3 }, 'todayMessages')
    check(stale.updates.length === 1, 'D1 跨日：只发一次 update（不拆成两次写，避免中途被读到脏值）')
    const u1 = (stale.updates[0] || {}).data || {}
    check(u1.todayMessages === 1 && u1.todayCommands === 0,
      'D2 跨日 + 本次计消息 ⇒ todayMessages=1、todayCommands=0（昨天的 8/3 被清掉）')
    check(u1.statsDate === todayKey, 'D3 跨日写入新日期键：' + todayKey)
    check(!u1.__inc, 'D4 跨日走绝对赋值（seed[field]=by），不是 inc 到旧值上')

    // 场景 2：文档属于今天 ⇒ 正常 inc
    const same = await runIncDash({ _id: 'd2', statsDate: todayKey, todayMessages: 2, todayCommands: 1 }, 'todayCommands')
    check(same.updates.length === 1, 'D5 同日：发一次 update')
    const u2 = (same.updates[0] || {}).data || {}
    check(u2.todayCommands && u2.todayCommands.__inc === 1,
      'D6 同日走原子 inc(1)（并发安全，不会丢计数）')
    check(u2.statsDate === todayKey, 'D7 同日也刷新 statsDate（防跨零点后仍写旧键）')

    // 场景 3：无文档 ⇒ 创建时带 statsDate
    const fresh = await runIncDash(null, 'todayMessages')
    check(fresh.adds.length === 1, 'D8 无快照：新建一条文档')
    const a1 = fresh.adds[0] || {}
    check(a1.statsDate === todayKey, 'D9 新建文档就带 statsDate（否则读侧会判 not fresh）')
    check(a1.todayMessages === 1 && a1.todayCommands === 0, 'D10 新建时本次字段=1、另一字段=0')

    // 自证：跨日与同日的 payload 形状必须不同（否则 D2/D6 无法区分真实行为）
    check(u1.todayMessages !== undefined && u2.todayMessages === undefined,
      'D11 自证：跨日写绝对字段、同日只写 inc 字段 —— 两条路径真不同（非恒绿）')

    // ═══════════════════════════════════════════════════════════
    console.log('\n═══ E. 前端：如实标注 + 样式类双向锁 ═══')
    // ═══════════════════════════════════════════════════════════

    check(/todaySrc:/.test(mpJs) && /todayTrunc:/.test(mpJs),
      'E1 dashboard.js 派生 todaySrc / todayTrunc（不把来源判断塞进 wxml 表达式）')
    check(/d\.todaySource/.test(mpJs) && /d\.todayTruncated/.test(mpJs),
      'E2 从 overview 返回值读取 todaySource / todayTruncated')
    check(/\|\|\s*'logs'/.test(mpJs), 'E3 缺省视作 logs（后端未升级时前端不误报「估算」）')

    const msgCard = (mpWxml.match(/今日消息[\s\S]{0,160}/) || [''])[0]
    const cmdCard = (mpWxml.match(/今日命令[\s\S]{0,160}/) || [''])[0]
    check(/viz\.todaySrc\s*!==\s*'logs'/.test(msgCard), 'E4 「今日消息」卡片在非 logs 时标注（估算）')
    check(/viz\.todaySrc\s*!==\s*'logs'/.test(cmdCard), 'E5 「今日命令」卡片在非 logs 时标注（估算）')
    check(count(mpWxml, 'viz-src') >= 2, 'E6 两张卡片各有一处标注类（实测 ' + count(mpWxml, 'viz-src') + ' 处）')
    check(count(mpWxml, 'viz.todayTrunc') >= 2, 'E7 两张卡片都有截断提示分支')

    // 双向锁：wxml 用到的类必须在 wxss 真定义（项目铁律）
    check(/\.viz-src\s*\{/.test(mpWxss), 'E8 `.viz-src` 在 dashboard.wxss 真定义（非只写不定义）')
    check(/\.viz-src\s*\{/.test(mpWxss) && !/\.viz-src-xyz\s*\{/.test(mpWxss),
      'E9 自证：定义探测器对不存在的类返回 false（防正则写错恒绿）')

    // 嵌套 <text> 结构：标注必须内联在 label 内，否则 .viz-head 的 space-between 会被挤乱
    check(/<text class="viz-label">今日消息<text wx:if=/.test(mpWxml.replace(/\s+/g, ' ')) ||
      /<text class="viz-label">今日消息<text wx:if=/.test(mpWxml),
      'E10 标注内联在 label 的 <text> 内（不新增同级节点，布局不变）')

    // ═══════════════════════════════════════════════════════════
    console.log('\n' + '='.repeat(46))
    if (failures === 0) {
      console.log('✅ verify-dashboard-today-count: ALL PASS')
    } else {
      console.log('❌ verify-dashboard-today-count: ' + failures + ' 项失败')
    }
    console.log('='.repeat(46))
    process.exit(failures === 0 ? 0 : 1)
  })()
}

main()
