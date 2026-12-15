// 定点断言：看板「活跃用户」与 C2C「最近联系人」口径重写（2026-10-09）
//
// 用法：node scripts/verify-qq-bot-api-active-users.js
//
// 背景（血泪教训，2026-10-09）：
//   旧实现把「签到积分表 community_points」当活跃用户唯一来源（还带 garden_state 死分支），
//   而真实互动记录在 c2c_history（单聊）里完全没被读 —— 于是看板卡片显示 5 个签到过的人，
//   点开弹窗却是另一批人，且都不是「最近跟机器人互动过的用户」。
//   C2C 页 handleC2cHistory 旧实现按 sendTime 降序，但入站记录(direction='in')只有 receiveTime，
//   导致「最近联系人」排序失序；前端 _loadRecentUsers 又只认 targetOpenid（出站字段），
//   入站互动过的用户根本进不了联系人列表。
//
// 本次修复（唯一口径入口 _collectActiveUsers）：
//   ① 看板卡片 activeUsers 与弹窗明细 total 同源（都调 _collectActiveUsers），不再打架；
//   ② 合并 c2c_history(in:fromOpenid / out:targetOpenid) + cmd_history + community_points，
//      按最近互动时间倒序，才是「最近跟机器人互动的用户」；
//   ③ handleC2cHistory 改按系统字段 _createTime 排序 + 支持 direction 过滤；
//   ④ known_groups 里的假群 ID（TEST_GROUP_BOTLOOP / 中文「帮助」等）不再虚高「活跃群」。
//   ⑤（2026-10-09 第二轮）看板「活跃用户」昵称解析从「单源(仅跨bot积分表)」升级为「多源合并」：
//      名册 group_members → 群发言 group_events(MSG_SEND) → 同bot积分 → 跨bot积分兜底，
//      并统一用 _validNick（口径对齐 c2c 页 _nickLooksLikeId）清洗占位串，
//      修「群发言里有真名、积分表只有截断 openid 占位，看板却显示 QQ用户·尾4位」的 bug。
//
// 本脚本两条腿：
//   A. 真跑 _collectActiveUsers（从源码提取函数 + 内存假 DB），验证合并/排序/隔离/昵称解析正确；
//   B. 源码级防漂移，锁死上面这些 invariant 不被改回。

const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const API = 'cloudfunctions/qq-bot-api/index.js'
const C2C_PAGE = 'miniprogram/pages/c2c/c2c.js'
const DASH_WXML = 'miniprogram/pages/dashboard/dashboard.wxml'

function extractFn(src, name) {
  const re = new RegExp('^(?:async )?function ' + name + '\\([\\s\\S]*?^\\}', 'm')
  const m = src.match(re)
  if (!m) throw new Error('未能从源码提取 ' + name + '（改动了函数定义格式？）')
  return m[0]
}

// 剥离注释，避免「解释性注释」里提到 community_points / garden_state 干扰负向断言
function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

let failures = 0
function check(cond, label, extra) {
  if (cond) { console.log('  OK   ' + label); return true }
  console.log('  FAIL ' + label + (extra ? ' → ' + extra : ''))
  failures++
  return false
}

// ── 内存假 DB（支持 where 多键精确匹配 + _.in(...) 批量匹配 + orderBy/limit 链式，不影响结果，由算法自己排序）──
// ⚠️ 2026-10-09 第二轮：看板昵称回查链用 _.in(batch) 分批查询（与云端 where-in 上限 20 一致），
//    故假 DB 必须支持 _.in 算子（见下方 _mock.in 实现与 match 的 __in 分支）。
function makeEnv(seed) {
  const state = { queries: [] }
  const match = (row, where) => Object.keys(where || {}).every(function (k) {
    const wv = where[k]
    if (wv && typeof wv === 'object' && wv.__in) return wv.__in.indexOf(row[k]) >= 0
    return row[k] === wv
  })
  const db = {
    collection: (name) => ({
      where: (where) => {
        const filtered = () => (seed[name] || []).filter(r => match(r, where))
        const chain = {
          orderBy: () => chain,
          limit: () => chain,
          get: async () => { state.queries.push(name); return { data: filtered() } },
          count: async () => { state.queries.push(name); return { total: filtered().length } },
        }
        return chain
      }
    })
  }
  return { db, state }
}

// _.in 算子模拟：返回带 __in 标记的查询值，交由 makeEnv.match 识别
function makeIn(arr) { return { __in: arr } }
const _mock = { in: makeIn }

// 从源码提取「昵称解析全量函数包」并真跑（含 _validNick / _nickLooksLikeId /
// _resolveC2cNicknames / _learntNamesFromGroupEvents / _userNickBackfill 等新增依赖）。
// 这些函数都通过参数化的 db / COL_* / _ 注入，不依赖云端全局。
function buildActiveUsersApi(src, env) {
  const bundle = [
    extractFn(src, '_msOf'),
    extractFn(src, '_cleanNick'),
    extractFn(src, '_botMatchWhere'),
    extractFn(src, '_nickLooksLikeId'),
    extractFn(src, '_validNick'),
    extractFn(src, '_resolveC2cNicknames'),
    extractFn(src, '_learntNamesFromGroupEvents'),
    extractFn(src, '_userNickBackfill'),
    extractFn(src, '_collectActiveUsers'),
  ].join('\n')
  // eslint-disable-next-line no-new-func
  return new Function(
    'db', 'COL_C2C_HISTORY', 'COL_CMD_HISTORY', 'COL_COMMUNITY_POINTS', 'COL_EVENTS', 'COL_MEMBERS', '_', 'console',
    bundle + '\nreturn { _msOf, _cleanNick, _botMatchWhere, _nickLooksLikeId, _validNick, _resolveC2cNicknames, _learntNamesFromGroupEvents, _userNickBackfill, _collectActiveUsers }'
  )(env.db, 'c2c_history', 'cmd_history', 'community_points', 'group_events', 'group_members', _mock,
    { log() {}, warn() {}, error() {} })
}

// =================== A. 真跑算法 ===================
async function runAlgorithm() {
  const src = fs.readFileSync(path.join(ROOT, API), 'utf8')

  // 时间轴（毫秒）：EEE(1000) < AAA(2000) < CCC(3000) < BBB(4000) < DDD(5000) < ZZZ(9000)
  // 每条都给真名 ⇒ withNick 路径下 need 为空，不触发 _userNickBackfill，
  // 从而能纯粹验证「合并 + 按最近时间倒序 + 隔离」这条主链路（与看板弹窗明细同源）。
  const seed = {
    c2c_history: [
      { ownerUserId: 'u1', botAppId: 'b1', direction: 'in',  fromOpenid: 'AAA', receiveTime: 2000, nickname: '阿强' },
      { ownerUserId: 'u1', botAppId: 'b1', direction: 'out', targetOpenid: 'BBB', sendTime: 4000, nickname: '小贝' },
      { ownerUserId: 'u1', botAppId: 'b1', direction: 'in',  fromOpenid: 'CCC', receiveTime: 3000, nickname: '阿菜' },
      // 其他用户/机器人写的记录：ownerUserId 不同 ⇒ 必须被 where 过滤掉
      { ownerUserId: 'u2', botAppId: 'b1', direction: 'in',  fromOpenid: 'ZZZ', receiveTime: 9000, nickname: '贼贼' },
    ],
    cmd_history: [
      { botAppId: 'b1', userKey: 'DDD', _createTime: 5000, nickname: '大迪' },
    ],
    community_points: [
      { botAppId: 'b1', openid: 'EEE', _updateTime: 1000, points: 99, nickname: '小易' },
    ],
    group_members: [],
    group_events: [],
  }
  const env = makeEnv(seed)
  const api = buildActiveUsersApi(src, env)

  console.log('\n=== A1. _collectActiveUsers：合并真实互动 + 按最近时间排序 + ownerUserId 隔离 ===')
  // 走 withNick=true（默认，与看板弹窗明细同源）—— 该路径才会执行倒序排序与昵称回查
  const r1 = await api._collectActiveUsers('b1', 'u1', { c2c: 300, cmd: 200, points: 200 })
  const ids1 = r1.list.map(u => u.id)
  check(r1.total === 5, '用户数 = 5（AAA/BBB/CCC/DDD/EEE，不含其他用户的 ZZZ）', '实际: ' + r1.total)
  check(ids1.indexOf('ZZZ') < 0, '其他 ownerUserId 的 ZZZ 被隔离过滤')
  check(ids1[0] === 'DDD', '最近互动排第一 = DDD(cmd,5000)', '实际: ' + ids1[0])
  check(JSON.stringify(ids1) === JSON.stringify(['DDD', 'BBB', 'CCC', 'AAA', 'EEE']),
    '倒序正确 = [DDD,BBB,CCC,AAA,EEE]', '实际: ' + JSON.stringify(ids1))

  console.log('\n=== A2. _collectActiveUsers：ownerUserId 为空 ⇒ 走 _botMatchWhere（按 bot 聚合，含其他用户）===')
  const r2 = await api._collectActiveUsers('b1', '', { c2c: 300, cmd: 200, points: 200 })
  check(r2.total === 6, 'bot 级聚合 = 6（含 u2 的 ZZZ，因只看 botAppId）', '实际: ' + r2.total)
  check(r2.list[0].id === 'ZZZ', 'ZZZ(9000) 在 bot 级口径下排第一', '实际: ' + r2.list[0].id)

  console.log('\n=== A3. _isJunkGroupId：排除测试残留与中文占位 ===')
  const bundle2 = [extractFn(src, '_isTestGid'), extractFn(src, '_isJunkGroupId')].join('\n')
  // eslint-disable-next-line no-new-func
  const junk = new Function(bundle2 + '\nreturn { _isTestGid, _isJunkGroupId }')()
  check(junk._isJunkGroupId('帮助') === true, '中文占位「帮助」→ 判为垃圾群')
  check(junk._isJunkGroupId('TEST_GROUP_BOTLOOP') === true, 'TEST_GROUP_BOTLOOP → 判为垃圾群')
  check(junk._isJunkGroupId('') === true, '空串 → 判为垃圾群')
  check(junk._isJunkGroupId('E6C2ABCD1234EFGH') === false, '正常 base64url 群 openid → 不过滤')
  check(junk._isTestGid('帮助') === false && junk._isJunkGroupId('帮助') === true,
    '_isJunkGroupId 比 _isTestGid 更严（能抓中文占位，旧 _isTestGid 抓不到）')
}

// =================== A4/A5. 真跑「昵称多源合并」链路（2026-10-09 第二轮核心修复）===================
async function runNicknameResolution() {
  const src = fs.readFileSync(path.join(ROOT, API), 'utf8')

  // 用户 U：唯一真名来源是 group_events 群发言；c2c 因 QQ 单聊不下发昵称而空、积分表只有截断 openid 占位。
  // 这是线上实测的典型失败场景：2D1052E2… 在 community_points 只有占位 '2D1052E2'，
  // 真名 '✨5²' 只存在于 group_events / group_members。
  const U = '2D1052E224F9A204FCC3B7D9ABFA43DA'
  const seedU = {
    c2c_history: [
      { ownerUserId: 'u1', botAppId: 'b1', direction: 'in', fromOpenid: U, receiveTime: 4000, nickname: '' }, // C2C 无昵称（线上实况）
    ],
    cmd_history: [],
    community_points: [
      { botAppId: 'b1', openid: U, _updateTime: 1000, points: 5, nickname: '2D1052E2' }, // 截断 openid 占位，必须被拒
    ],
    group_members: [], // 名册查不到
    group_events: [
      { botAppId: 'b1', type: 'MSG_SEND', memberId: U, nickname: '✨5²' }, // 群发言真名（只本 bot）
    ],
  }

  console.log('\n=== A4. _collectActiveUsers：群发言真名补全（修「有真名却显示 QQ用户·尾4位」）===')
  const api = buildActiveUsersApi(src, makeEnv(seedU))
  const r = await api._collectActiveUsers('b1', 'u1', { c2c: 300, cmd: 200, points: 200 })
  const u = r.list.find(x => x.id === U)
  check(!!u, '用户 U 进入活跃列表（c2c 单聊互动触发）')
  check(u && u.name === '✨5²', 'U 昵称来自 group_events 群发言 = ✨5²（不再兜底 QQ用户·尾4位）', '实际: ' + (u && u.name))
  check(u && u.source === '单聊互动', 'U 互动来源标记正确 = 单聊互动（c2c 触发）', '实际: ' + (u && u.source))
  // 反向确认：占位串绝不能被当昵称
  check(api._validNick('2D1052E2', U) === '', "_validNick('2D1052E2', openid) → 空（截断 openid 占位被 _nickLooksLikeId 拒）", '实际: ' + api._validNick('2D1052E2', U))
  check(api._validNick('✨5²', U) === '✨5²', "_validNick('✨5²', openid) → 保留真名", '实际: ' + api._validNick('✨5²', U))

  console.log('\n=== A5. _collectActiveUsers：全源查不到真名 ⇒ 中性兜底 QQ用户·尾4位 ===')
  const V = 'ABCDEF1234567890ABCDEF1234567890'
  const seedV = {
    c2c_history: [
      { ownerUserId: 'u1', botAppId: 'b1', direction: 'in', fromOpenid: V, receiveTime: 4000, nickname: '' },
    ],
    cmd_history: [],
    community_points: [],
    group_members: [],
    group_events: [],
  }
  const apiV = buildActiveUsersApi(src, makeEnv(seedV))
  const r2 = await apiV._collectActiveUsers('b1', 'u1', { c2c: 300, cmd: 200, points: 200 })
  const v = r2.list.find(x => x.id === V)
  check(v && v.name === 'QQ用户·' + V.slice(-4).toUpperCase(),
    'V 全源查不到 → 中性兜底 = QQ用户·' + V.slice(-4).toUpperCase(), '实际: ' + (v && v.name))
}

// =================== B. 源码级防漂移 ===================
function runSourceChecks() {
  const apiSrc = fs.readFileSync(path.join(ROOT, API), 'utf8')
  const c2cSrc = fs.readFileSync(path.join(ROOT, C2C_PAGE), 'utf8')
  const wxmlSrc = fs.readFileSync(path.join(ROOT, DASH_WXML), 'utf8')

  console.log('\n=== B1. handleDashboardActiveList：users/groups 分支各走唯一口径入口 ===')
  const activeListRaw = extractFn(apiSrc, 'handleDashboardActiveList')
  const activeList = stripComments(activeListRaw)   // 剥离注释后再做负向断言，避免解释性注释误伤
  check(/_collectActiveUsers\(/.test(activeListRaw), 'users 分支调用 _collectActiveUsers（唯一口径入口）')
  check(activeList.indexOf('community_points') < 0, 'users 分支不再直接查 community_points（旧 bug）')
  check(/garden_state|COL_GARDEN/.test(activeList) === false, 'users 分支不再引用 garden_state 死分支（旧 bug）')
  // 2026-10-17：群分支不再直接读 known_groups 全量，改走 _collectActiveGroupsToday
  //   ⇒ 垃圾群 ID 过滤随之收进该入口，断言必须挂到真正持有过滤的调用点（否则恒绿）。
  check(/_collectActiveGroupsToday\(/.test(activeListRaw), 'groups 分支调用 _collectActiveGroupsToday（唯一口径入口）')
  const grpHelper = stripComments(extractFn(apiSrc, '_collectActiveGroupsToday'))
  check(/_isJunkGroupId\(/.test(grpHelper), '群口径入口内过滤垃圾群 ID（_isJunkGroupId，TEST_*/中文占位/空格）')

  console.log('\n=== B2. handleDashboardOverview：activeUsers/activeGroups 卡片与弹窗同源 ===')
  const overview = extractFn(apiSrc, 'handleDashboardOverview')
  check(/_collectActiveUsers\(/.test(overview), 'activeUsers 聚合调用 _collectActiveUsers（卡片===弹窗 total）')
  check(/_collectActiveGroupsToday\(/.test(overview), 'activeGroups 聚合调用 _collectActiveGroupsToday（卡片===弹窗 total）')
  check(/_isJunkGroupId\(/.test(overview) === false, 'overview 不再自己数 known_groups 全量（"已知群"≠"活跃群"，旧口径）')

  console.log('\n=== B7. 「今日」口径（2026-10-17 主人要求：只显示当天）===')
  check(/_bjDayStartMs\(\)/.test(activeListRaw), '弹窗用 _bjDayStartMs() 取今日 0 点（东八区）')
  check(/sinceMs\s*:\s*sinceMs|sinceMs\s*:\s*_bjDayStartMs\(\)/.test(activeListRaw),
    '弹窗把 sinceMs 传给 _collectActiveUsers（只列今天互动过的人）')
  const collectSrc = extractFn(apiSrc, '_collectActiveUsers')
  check(/opt\.sinceMs/.test(collectSrc) && /u\.lastMs\s*\|\|\s*0\)\s*>=\s*sinceMs/.test(collectSrc),
    '_collectActiveUsers 按 lastMs >= sinceMs 过滤（今日口径真正生效）')
  check(/_bjDayStartMs\(\)/.test(overview), 'overview 卡片也传今日口径（卡片数字=今日，不是历史累计）')
  check(/group_activity|COL_GROUP_ACTIVITY/.test(grpHelper), '群今日口径①：读 group_activity 当日计数')
  check(/MSG_SEND/.test(grpHelper) && /group_events|COL_EVENTS/.test(grpHelper),
    '群今日口径②：读 group_events 的 MSG_SEND 群发言（最硬信号）')
  check(/lastSeen/.test(grpHelper), '群今日口径③：known_groups.lastSeen >= 今日 0 点')
  check(/lastMs\s*>=\s*since/.test(grpHelper), '群口径必须真的按今日时间过滤（不能只读字段不算）')
  check(/今日 \{\{activeModal\.total\}\}/.test(wxmlSrc), '弹窗摘要写明「今日 N」（口径对用户可见）')

  console.log('\n=== B3. handleC2cHistory：_createTime 排序 + direction 过滤 ===')
  const c2cHist = extractFn(apiSrc, 'handleC2cHistory')
  check(/orderBy\('_createTime',\s*'desc'\)/.test(c2cHist), 'handleC2cHistory 按 _createTime 降序（修入站无 sendTime 失序 bug）')
  check(c2cHist.indexOf("orderBy('sendTime'") < 0 && c2cHist.indexOf('orderBy("sendTime"') < 0,
    'handleC2cHistory 不再按 sendTime 排序（旧 bug）')
  check(/direction\s*===?\s*['"]out['"]|direction\s*===?\s*['"]in['"]/.test(c2cHist) || /where\.direction\s*=/.test(c2cHist),
    'handleC2cHistory 支持 direction 过滤（all/out/in）')

  console.log('\n=== B4. 前端 c2c.js：最近联系人覆盖入站 + 出站，按对方字段去重 ===')
  check(/function peerOpenid/.test(c2cSrc), 'c2c.js 新增 peerOpenid（入站 fromOpenid / 出站 targetOpenid）')
  check(/api\.call\('c2c\/history',\s*\{[^}]*direction:\s*'all'/.test(c2cSrc), '_loadRecentUsers 传 direction:\'all\'（入站+出站都纳入）')
  check(/api\.call\('c2c\/history',\s*\{[^}]*direction:\s*'out'/.test(c2cSrc), '_loadHistory 传 direction:\'out\'（仅撤回列表）')
  check(/peerOpenid\(item\)/.test(c2cSrc), '_loadRecentUsers / _loadInbox 用 peerOpenid 取对方（不再只认 targetOpenid）')

  console.log('\n=== B5. 前端 dashboard.wxml：弹窗展示互动来源 ===')
  check(/item\.source/.test(wxmlSrc) && /active-source/.test(wxmlSrc), '活跃用户弹窗展示 item.source（单聊/指令/签到互动）')

  console.log('\n=== B6. _collectActiveUsers：昵称多源合并契约（2026-10-09 第二轮）===')
  const collectRaw = extractFn(apiSrc, '_collectActiveUsers')
  const collect = stripComments(collectRaw)
  check(/_validNick\(/.test(collectRaw), '_collectActiveUsers 用 _validNick 统一清洗占位串（替代旧 _cleanNick 单点判定）')
  check(/_resolveC2cNicknames\(/.test(collectRaw), '昵称源①+③：调 _resolveC2cNicknames（名册 + 同bot积分，命中即短路）')
  check(/_learntNamesFromGroupEvents\(/.test(collectRaw), '昵称源②：调 _learntNamesFromGroupEvents（群发言 MSG_SEND，量最大的真名金矿）')
  check(/_userNickBackfill\(/.test(collectRaw), '昵称源④：调 _userNickBackfill（跨 bot 积分表兜底）')
  const learnt = extractFn(apiSrc, '_learntNamesFromGroupEvents')
  check(/group_events|COL_EVENTS/.test(learnt), '_learntNamesFromGroupEvents 只读 group_events 集合（昵称金矿）')
  check(/type:\s*'MSG_SEND'/.test(learnt), '_learntNamesFromGroupEvents 限定 type=MSG_SEND（群发言事件）')
  check(/botAppId:\s*appId/.test(learnt) || /botAppId:\s*appId,/.test(learnt), '_learntNamesFromGroupEvents 限定本 bot（openid 按 bot 发放，不可跨 bot）')
}

async function main() {
  await runAlgorithm()
  await runNicknameResolution()
  runSourceChecks()
  console.log('\n' + (failures === 0 ? '✅ 全部通过' : '❌ 失败 ' + failures + ' 项'))
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((e) => { console.error('脚本自身异常：', e); process.exit(2) })
