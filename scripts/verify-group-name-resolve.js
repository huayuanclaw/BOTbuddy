/**
 * 守卫：群名解析（2026-10-06）
 *
 * 事故：看板「活跃群」弹窗里 6/12 个群显示「未命名群」，而名字其实就在库里。
 *
 * 🚨 根因（值得记住的**数据模型陷阱**）：
 *   `known_groups` 是**按 botAppId 分行**存的（同一个群被 N 个 bot 加入 ⇒ N 行），
 *   但「群名」是**群**的属性，不是「bot+群」的属性。
 *   各 bot 收到群名片变更事件的时机不同 ⇒ 同一个 groupOpenid：
 *     bot A 行 name='QQ机器人测试群'，bot B 行 name=''
 *   而 `dashboard/active_list` 只按 `where(botAppId=当前bot)` 读**本 bot 的行**
 *   ⇒ 空名直接落到「未命名群」，**名字就在隔壁行却读不到**。
 *
 * 契约（断言挂在真正持有赋值的方法上）：
 *   ① 空名时必须**跨 bot 回查**（按 groupOpenid），而不是直接落「未命名群」；
 *   ② 回查取**第一个非空**（同 openid 多行时后者会覆盖前者 ⇒ 名字可能串）；
 *   ③ 仍无名的**最多问 5 个**官方 API 并写回（自愈），且先滤掉 TEST_/PROBE_ 假 openid；
 *   ④ 只读看板接口**不得**因补名变成慢接口/写接口。
 */
'use strict'
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const read = (p) => (fs.existsSync(p) ? fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n') : '')

let pass = 0
let fail = 0
const bad = []
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name) } else { fail++; bad.push(name); console.log('  ❌ ' + name + (detail ? '\n       ↳ ' + detail : '')) }
}

const IDX = read('cloudfunctions/qq-bot-api/index.js')

// 括号配平提取函数体（不能用 slice 到下一个同名，否则会串到别处）
function extractFn(src, name) {
  const m = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(').exec(src)
  if (!m) return ''
  const parenOpen = src.indexOf('(', m.index)
  let pd = 0
  let parenEnd = -1
  for (let i = parenOpen; i < src.length; i++) {
    if (src[i] === '(') pd++
    else if (src[i] === ')') { pd--; if (pd === 0) { parenEnd = i; break } }
  }
  if (parenEnd < 0) return ''
  const braceOpen = src.indexOf('{', parenEnd)
  let d = 0
  for (let i = braceOpen; i < src.length; i++) {
    if (src[i] === '{') d++
    else if (src[i] === '}') { d--; if (d === 0) return src.slice(m.index, i + 1) }
  }
  return ''
}

console.log('══════ 守卫：群名解析（看板「未命名群」）══════')

const handler = extractFn(IDX, 'handleDashboardActiveList')
const backfill = extractFn(IDX, '_groupNameBackfill')
const isTest = extractFn(IDX, '_isTestGid')

ok('D0 三个函数都提取到了（提取器失效时不得静默为真）',
  handler.length > 200 && backfill.length > 50 && isTest.length > 20,
  'handler=' + handler.length + ' backfill=' + backfill.length + ' isTest=' + isTest.length)

ok('G1 空名时先走跨 bot 回查，再落「未命名群」',
  handler.indexOf('_groupNameBackfill') > 0 &&
  /own\s*\|\|\s*nameByGid\.get\(gid\)\s*\|\|\s*'未命名群'/.test(handler),
  '未找到「本行 || 回查 || 未命名群」三级回退链')

// 🚨 G1b 是对 G1 的**必要补强**：G1 只验「链路形状」，把回查调用换成 `new Map()`
//   仍然 100% 通过（第一版守卫就踩了这个假绿）。所以必须额外断言
//   **回查结果真的进了 nameByGid 变量**且变量来自那个调用。
ok('G1b nameByGid 必须**由回查调用赋值**（防止把回查换成空 Map 也照样通过）',
  /(?:const|let|var)\s+nameByGid\s*=\s*await\s+_groupNameBackfill\(/.test(handler),
  'nameByGid 不是来自 _groupNameBackfill 的返回值 ⇒ 回查被短路了')

ok('G2 回查是按 groupOpenid 批量查（一次 where-in，不是逐条 N+1）',
  /groupOpenid:\s*_\.in\(/.test(backfill),
  '回查未用 where-in 批量，会退化成 N+1')

ok('G3 where-in 按 20 分批（CloudBase where-in 上限 20）',
  /i\s*\+=\s*20/.test(backfill) && /_\.in\(batch\)/.test(backfill),
  '未分批：超过 20 个会直接失败')

ok('G4 同 openid 多行时取**第一个非空**（不得用最后一行覆盖 ⇒ 名字会串）',
  /if\s*\(\s*nm\s*&&\s*gid\s*&&\s*!\s*out\.has\(gid\)\s*\)/.test(backfill) ||
  /!\s*out\.has\(gid\)/.test(backfill),
  '未用 !out.has(gid) 保护 ⇒ 后到的行会覆盖先到的名字')

ok('G5 仍无名的才问官方 API，且**硬上限 5 个**（看板不能变慢接口）',
  /\.slice\(0,\s*5\)/.test(handler) && /_resolveGroupNameFromQQ/.test(handler),
  '补名无数量上限 ⇒ 十几个群会把这个只读接口拖到超时')

ok('G6 问官方 API 前先滤掉测试/假 openid（TEST_/PROBE_/BOTLOOP…）',
  handler.indexOf('_isTestGid') > 0 && isTest.indexOf('TEST') > 0 && isTest.indexOf('PROBE') > 0,
  '未滤假 openid ⇒ 补名额度全耗在无意义请求上')

ok('G7 复用已有的 _resolveGroupNameFromQQ，不重写裸 client 调用',
  handler.indexOf('_resolveGroupNameFromQQ') > 0 &&
  !/client\.getGroupInfo\(/.test(handler),
  'handler 里直接调 client.getGroupInfo ⇒ 绕过了「必须用该群内机器人凭证 + 多 bot 尝试 + 3s 超时」')

ok('G8 补到名字后写回 known_groups（自愈，下次不用再问）',
  /\.update\(\{\s*data:\s*\{\s*name:/.test(handler) && /_nameFrom/.test(handler))

ok('G9 写回按 groupOpenid 精确定位，不用 where({botAppId}) 粗写多行',
  /\.where\(\{\s*groupOpenid:\s*gid\s*\}\)/.test(handler),
  '粗写会把同群其它 bot 的行也一起改掉 ⇒ 跨 bot 隔离被破坏')

ok('G10 拿不到名字时**如实**保持「未命名群」，绝不编造',
  /catch[\s\S]{0,200}保持|保持「未命名群」|绝不假装有名字/.test(handler) &&
  !/\|\|\s*'群\s*'\s*\+\s*slice/.test(handler))

// ── H. 昵称跨 bot 回查（2026-10-06，与群名同源的第二处）──
// 现象：看板「活跃用户」弹窗里 3 个用户显示「未命名用户」，右侧只有 openid。
// 根因与 G 组**完全同源**：`community_points` 也按 botAppId 分行存，而昵称是**用户**的属性。
//   同一个 openid：bot 1903407841 行 nickname='捍卫周末'（真名），
//                  本 bot 行 nickname='EDF0A909'（**截断 openid 占位串**，拉名失败时写的）。
//   本 bot 行 ⇒ `_cleanNick` 判为「像 ID」清空 ⇒ 落「未命名用户」；
//   而真名就在隔壁行。**只读本 bot 行永远拿不到。**
const nickBackfill = extractFn(IDX, '_userNickBackfill')
// 概览（算「活跃用户/活跃群」两个大数字的那个）
const overview = extractFn(IDX, 'handleDashboardOverview')
// 🚨 2026-10-09 重写后，活跃用户的「昵称回查 + 多源合并 + bot 隔离」全部收进 _collectActiveUsers
//   （handleDashboardOverview / handleDashboardActiveList 只是调用它）。守卫必须把断言挂到这里，
//   否则会像历史版本那样抽到错的/handler 而假红。
const collect = extractFn(IDX, '_collectActiveUsers')
// 2026-10-17：今日活跃群的唯一口径入口（卡片数字 === 弹窗 total 同源）。守卫必须单独抽到它，
//   否则「把 known_groups 改回读全表」会静默假绿。
const groupToday = extractFn(IDX, '_collectActiveGroupsToday')
ok('H0 _userNickBackfill 提取到了（提取器失效时不得静默为真）', nickBackfill.length > 50, 'len=' + nickBackfill.length)
ok('H0b _collectActiveUsers 提取到了（活跃用户唯一口径入口，抽取失效不得静默为真）',
  collect.length > 800, 'len=' + collect.length)
ok('H0c _collectActiveGroupsToday 提取到了（今日活跃群唯一口径入口，抽取失效不得静默为真）',
  groupToday.length > 800, 'len=' + groupToday.length)
ok('H1 昵称回查按 openid where-in 批量查（不是逐条 N+1）',
  /openid:\s*_\.in\(/.test(nickBackfill))
ok('H2 where-in 按 20 分批（CloudBase 上限 20）',
  /i\s*\+=\s*20/.test(nickBackfill) && /_\.in\(batch\)/.test(nickBackfill))
ok('H3 回查来的昵称**也要过 _cleanNick**（别把另一行的 openid 占位串搬过来）',
  /_cleanNick\(/.test(nickBackfill))
ok('H4 同 openid 多行时取**第一个通过清洗的非空**（不得被最后一行覆盖）',
  /!\s*out\.has\(oid\)/.test(nickBackfill))
ok('H5 只回填「清洗后仍无名」的用户（有名的不覆盖）',
  /if \(!u\.name\) u\.name = _validNick\(nickByOid\.get\(u\.id\)/.test(collect),
  '未按「清洗后仍无名」过滤 ⇒ 会覆盖已有真名')
ok('H6 最终名字仍以 _validNick 收口（占位串绝不被显示出来）',
  /u\.name = _validNick\(nickByOid\.get\(u\.id\) \|\| ''/.test(collect),
  '最终名字未过 _validNick 清洗 ⇒ 占位串可能被显示')
ok('H7 回查失败不阻塞、不编造（保持「未命名用户」）',
  /catch[\s\S]{0,160}不阻塞|绝不假装有名字/.test(nickBackfill))
// H8 是对 H5 的**必要补强**：变异测试发现把回查调用换成 `new Map()`（=回查被完全短路）时，
// H5 只是**间接**变红，语义上并没有直接锁住「回查结果真的被用上」。⇒ 仿 G1b 加一条直接断言：
//   nickByOid 必须真的从 _userNickBackfill（及同链路 _resolveC2cNicknames / _learntNamesFromGroupEvents）
//   的返回值里被 fill 进 Map，才算「用上了」。
ok('H8 nickByOid 必须**由回查调用赋值**（防止把回查短路成空 Map 也照样通过）',
  /_userNickBackfill\(/.test(collect) && /nickByOid\.set\(/.test(collect),
  'nickByOid 没有接收回查结果 ⇒ 回查被短路了')
ok('H9 nickByOid 真的参与了最终名字的计算（不是查完就丢）',
  /nickByOid\.get\(u\.id\)/.test(collect))

// ── I. 看板「活跃用户/群」的**多 bot 隔离**（2026-10-06，与上面两组无关的真隔离 bug）──
// 现象：当前 bot 库里只有 5 个用户，看板却显示 **11**（群里还有别的 bot 的用户）。
// 根因：`activeUsers` 聚合三个数据源时**全部裸查、都没带 botAppId 过滤**：
//   · `community_points` 有 botAppId 却没 where ⇒ 直接漏 A 之外所有 bot 的用户
//   · `garden_state`    **全库无 botAppId 字段**（实测）且跨 bot 共用 ⇒ 物理上无法 where
//   · `cmd_history`     有 botAppId 却也没 where
// 而群数用的 `known_groups` **是带 `_botMatchWhere` 的** ⇒ 「群数对、用户数错」，
// 正是这种一个带过滤一个不带的不一致，最容易被当成「数据本来就该全局」。
ok('I0 提取到 handleDashboard* 概览函数（提取器失效不得静默为真）', overview.length > 200, 'len=' + overview.length)
ok('I1 活跃用户 community_points 按 botAppId 过滤（不是裸查）',
  (function () {
    const i = collect.indexOf('COL_COMMUNITY_POINTS')
    if (i < 0) return false
    const seg = collect.slice(Math.max(0, i - 200), i + 260)
    return /where\(_botMatchWhere\(appId\)\)/.test(seg)
  })(), 'community_points 未按 bot 过滤 ⇒ 把所有 bot 的用户都算进来')
ok('I2 活跃用户 cmd_history 也按 botAppId 过滤（原来同样没过滤）',
  (function () {
    const i = collect.indexOf('COL_CMD_HISTORY')
    if (i < 0) return true          // 该源已移除/改名 ⇒ 不断言
    const seg = collect.slice(Math.max(0, i - 200), i + 300)
    return /where\(_botMatchWhere\(appId\)\)/.test(seg)
  })(), 'cmd_history 未按 bot 过滤')
ok('I3 活跃用户按 bot 隔离（三方来源皆 _botMatchWhere，且无 botAppId 的 garden_state 已移除）',
  !/garden_state/.test(collect) && /_botMatchWhere\(appId\)/.test(collect),
  'garden_state 泄漏 或 来源未按 bot 过滤 ⇒ 别的 bot 用户被算成活跃')
ok('I4 明细 active_list 调用 _collectActiveUsers 时传入 appId（与概览同源同隔离）',
  /_collectActiveUsers\(\s*appId/.test(handler),
  '明细侧未把 appId 透传给 _collectActiveUsers ⇒ 隔离口径与概览不一致')
ok('I5 群侧仍带 bot 过滤（群数一直是对的，**别在修用户时把群改坏**）',
  // 2026-10-17：overview 的活跃群计数改走唯一口径 _collectActiveGroupsToday（今日活跃），
  //   known_groups 查询随之搬进该入口 ⇒ 断言必须挂到**真正持有过滤**的那一层，
  //   否则「把 helper 改成读全表」也能照样绿（旧写法会把过滤搬走后恒红/恒绿两难）。
  /_collectActiveGroupsToday\(/.test(overview) &&
  /COL_KNOWN_GROUPS\)\s*\.where\(_botMatchWhere\(appId\)\)/.test(groupToday),
  '群侧未按 bot 过滤 ⇒ 别的 bot 的群会被算成今日活跃')

// ── J. admin 页：群/频道列表的多 bot 隔离 + 频道目标缺失（2026-10-06）──
// 现象三连（同一批修）：
//   ① 「已加入群」列表混进别的 bot 的群（截图里有 1903407887 / 1903407841，当前 bot 是 1903406947）
//   ③ 「发送设置 → 选择群」同样混进别的 bot 的群 + 一堆 TEST_/PROBE_ 压测残留
//   ④ 「频道」tab 永远空、提示「请选择（可先点刷新）」，而库里其实已有 8+ 个子频道
// 根因：`_collectValidGroups()` 读 known_groups **全表**；`handleMdTargets` **没有 channel 分支**。
const groupList = extractFn(IDX, 'handleAdminGroupList')
const adminStats = extractFn(IDX, 'handleAdminStats')
const mdTargets = extractFn(IDX, 'handleMdTargets')
ok('J0 三个 handler 都提取到了（提取器失效不得静默为真）',
  groupList.length > 200 && adminStats.length > 200 && mdTargets.length > 200,
  'groupList=' + groupList.length + ' stats=' + adminStats.length + ' mdTargets=' + mdTargets.length)
ok('J1 _collectValidGroups 接受 appId 且按 bot 过滤（不再读全表）',
  /function _collectValidGroups\(appId\)/.test(IDX) &&
  /db\.collection\(COL_KNOWN_GROUPS\)\.where\(_botMatchWhere\(appId\)\)/.test(
    extractFn(IDX, '_collectValidGroups').replace(/\r\n/g, '\n')),
  '_collectValidGroups 仍在裸查全表 ⇒ 「已加入群」会列出所有 bot 的群')
ok('J2 appId 缺失时返回空，**不退化成全表**（隔离优先于展示）',
  (function () {
    const b = extractFn(IDX, '_collectValidGroups').replace(/\r\n/g, '\n')
    return /:\s*\{\s*data:\s*\[\]\s*\}/.test(b)
  })(), 'appId 缺失时若回退全表 ⇒ 未选机器人也会看到全部群')
ok('J3 admin/group_list 明细按当前激活 bot 取（传入 appId）',
  /_collectValidGroups\(listAppId\)/.test(groupList.replace(/\r\n/g, '\n')))
ok('J4 admin/stats 的群数与明细同口径（也传 appId，两者数字必须对得上）',
  /_collectValidGroups\(statsAppId\)/.test(adminStats.replace(/\r\n/g, '\n')))
ok('J5 md/targets 补上 **channel 分支**（④：频道 tab 原本永远空）',
  /type:\s*'channel'/.test(mdTargets) && /COL_CHANNELS/.test(mdTargets),
  'md/targets 仍只有 group + C2C ⇒ 频道目标选不到')
ok('J6 频道只收**可推送**类型（文字0 / 论坛10007，与前端 PUSHABLE 同源）',
  /ty\s*!==+\s*0\s*&&\s*ty\s*!==+\s*10007/.test(mdTargets.replace(/\r\n/g, '\n')),
  '未按 PUSHABLE=[0,10007] 过滤 ⇒ 会列出发不出去的频道（死选项）')
ok('J7 频道目标同样按 botAppId + ownerUserId 隔离',
  /botAppId:\s*appId/.test(mdTargets) && /ownerUserId/.test(mdTargets))
ok('J8 「选择目标」滤掉测试/探测残留群（TEST_/PROBE_/BOTLOOP，复用 _isTestGid）',
  /_isTestGid\(d\.groupOpenid\)/.test(mdTargets),
  '压测残留群会出现在目标选择器里（截图③）')

console.log('')
if (fail) {
  console.log('❌ ' + fail + ' 项未通过' + (bad.length ? '：\n  - ' + bad.join('\n  - ') : ''))
  process.exit(1)
}
console.log('✅ 全部 ' + pass + ' 项通过')
process.exit(0)
