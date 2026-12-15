#!/usr/bin/env node
/**
 * verify-admin-event-groupname.js
 * ─────────────────────────────────────────────────────────────────────────────
 * 锁死：后台管理「最近事件」必须显示**真群名**，不许退化成「群 B39894…2F29」。
 *
 * 报障原文（2026-10-22，主人附截图）：最近事件每条都是
 *   「QX Bot开发运维人员 在 群 B39894…2F29 发言」
 * 实测根因（云端 DB 复核，MCP 读 group_events）：
 *   group_events 的历史文档**只有 groupId（32 位 openid），从来没有 groupName 字段**
 *   ⇒ 前端 _eventName(ev.groupName, ev.groupId, '群') 只能走「群 + ID 片段」兜底。
 *   而 known_groups 里同一个 groupId 其实存着真名（「QQ机器人测试群」）。
 *
 * 修法（前后端各一层，缺一层就会在某个时点退回 ID 片段）：
 *   ① 后端 admin/recent_events：known_groups 批量回查 → 仍缺的最多 3 群实时问 QQ
 *   ② 前端 _formatEvents：用「已加入群」列表（groupList）做第二层映射
 *   ③ groupList 晚于 dashboard 到货 ⇒ 到货后 _refillEventGroupNames 重算（仅真变了才 setData）
 *
 * 铁律遵循：
 *   · 断言一律切到函数体内，不做整页 grep 计数（别处同名写法会掩护）
 *   · 每条切片先自证非空（否则正则写错会恒真）
 *   · 否定断言/反向锁先剔行注释
 *   · 「假名不得当名字」（本群/群聊/未知）必须两侧都过滤——
 *     known_groups.name 确实会被 webhook 落成占位符「本群」
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const API = path.join(ROOT, 'cloudfunctions/qq-bot-api/index.js')
const AJS = path.join(ROOT, 'miniprogram/pages/admin/admin.js')

let pass = 0
const fails = []
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fails.push(name); console.log('  ❌ ' + name) }
}

function read(p) {
  if (!fs.existsSync(p)) { console.log('❌ 文件不存在: ' + p); process.exit(1) }
  return fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
}

/**
 * 从 header 起按大括号配对截出完整函数体。
 * 🚨 必须从**函数体开括号**起算，且要**先跨过参数表**：
 *    ① header 自身可能就以 `{` 结尾（`_groupNameMap() {`），若从下一个 `\n` 开始找 `{` 就永远找不到；
 *    ② 签名带默认对象（`f(a, opts = {})`）时参数里的 `{`/`}` 会把 depth 提前归零，只截出函数头。
 *    做法：定位参数表的 `)` 再往后找 `{`（参数表里不会再出现 `)`）。
 */
function sliceFn(src, header) {
  const i = src.indexOf(header)
  if (i < 0) return ''
  const open = src.indexOf('(', i)
  if (open < 0) return ''
  const close = src.indexOf(')', open)
  if (close < 0) return ''
  const bodyStart = src.indexOf('{', close)
  if (bodyStart < 0) return ''
  let depth = 0
  for (let j = bodyStart; j < src.length; j++) {
    const c = src[j]
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return src.slice(i, j + 1)
    }
  }
  return ''
}

function stripLineComments(body) {
  return body.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')
}

const api = read(API)
const ajs = read(AJS)

// ═══════════════════════════════════════════════════════════════════════════
console.log('\nA. 后端 admin/recent_events —— 群名回填')

const evFn = sliceFn(api, 'async function handleAdminRecentEvents(event)')
ok(evFn.length > 1500, 'A0 自证：handleAdminRecentEvents 切片有效（' + evFn.length + ' 字符）')
const evCode = stripLineComments(evFn)

// 回填块：定位到「群名回填」注释之后的实际代码，避免断言被函数里别处的写法掩护。
// 注意注释已被剔掉 ⇒ 用第一处 `_groupNameBackfill(` 调用点定位（该函数在本函数内只有这一处调用）。
const idxBackfillCall = evCode.indexOf('_groupNameBackfill(')
ok(idxBackfillCall > 0, 'A1 handleAdminRecentEvents 内真的调用 _groupNameBackfill（known_groups 批量回查）')

const idxAssign = evCode.indexOf('_isFakeGroupName(e.groupName, gid)')
ok(idxAssign > 0 && idxAssign < idxBackfillCall,
  'A2 收集缺失群时先判「事件自带的 groupName 是否缺失/假名」（不覆盖已有真名）')

ok(/_groupNameBackfill\([\s\S]{0,400}?!_isFakeGroupName\(v,\s*gid\)/.test(evCode),
  'A3 known_groups 查回的占位假名（「本群」「群聊」等）必须过滤掉，不得直接当名字')

ok(evCode.indexOf('_resolveGroupNameFromQQ(') > 0,
  'A4 批量回查仍缺时，向 QQ 实时查群名（known_groups 未登记的新群也能显示）')

ok(/\.slice\(0,\s*3\)/.test(evCode),
  'A5 实时查询有数量上限（≤3 个群），避免拖垮云函数 25s 超时')

ok(/e\.groupName\s*=\s*nm/.test(evCode),
  'A6 查到名字后真的写回事件的 groupName（否则前端仍拿不到）')

// 作用域反向锁：evBotAppId 必须声明在 try 之外，否则回填块（在 try 之后）取不到
const idxDecl = evCode.indexOf('const evBotAppId')
const idxEventsDecl = evCode.indexOf('let events = []')
ok(idxDecl > 0 && idxEventsDecl > 0 && idxDecl < idxEventsDecl,
  'A7 evBotAppId 声明在 try/「let events」之前（否则补名块取不到 appId，实时查询会用错机器人凭证）')
ok((evCode.match(/const evBotAppId/g) || []).length === 1,
  'A8 反向锁：evBotAppId 只声明一次（不得在 try 内重复声明遮蔽外层）')

ok(/_isFakeGroupName\(/.test(api) && /function _isFakeGroupName/.test(api),
  'A9 _isFakeGroupName 定义存在（被回填块复用）')

// ═══════════════════════════════════════════════════════════════════════════
console.log('\nB. 前端 admin.js —— 第二层映射 + 晚到重算')

const fmtFn = sliceFn(ajs, '_formatEvents(events) {')
ok(fmtFn.length > 800, 'B0 自证：_formatEvents 切片有效（' + fmtFn.length + ' 字符）')
const fmtCode = stripLineComments(fmtFn)

ok(/_groupNameMap\(\)/.test(fmtCode),
  'B1 _formatEvents 使用群列表映射（_groupNameMap）做兜底')

ok(/this\._eventName\(ev\.groupName\s*\|\|\s*mappedName,\s*ev\.groupId,\s*'群'\)/.test(fmtCode),
  'B2 群名取值链 = 事件自带 groupName → 群列表映射 → ID 片段')

ok(!/this\._eventName\(ev\.groupName,\s*ev\.groupId,\s*'群'\)/.test(fmtCode),
  'B3 反向锁：不得退回裸 `_eventName(ev.groupName, ev.groupId, \'群\')`（那就是 ID 片段的源头）')

const mapFn = sliceFn(ajs, '_groupNameMap() {')
const mapCode = stripLineComments(mapFn)
ok(mapFn.length > 100, 'B4 自证：_groupNameMap 切片有效（' + mapFn.length + ' 字符）')
ok(/this\.data\.groupList/.test(mapCode) && /g\.name/.test(mapCode) && /g\.groupId/.test(mapCode),
  'B5 _groupNameMap 从 groupList 取 groupId → name')
ok(/if\s*\(gid\s*&&\s*nm\)\s*map\[gid\]\s*=\s*nm/.test(mapCode),
  'B6 空名不入映射（否则 ID 会被空串顶掉，反而丢掉 ID 兜底）')

const refillFn = sliceFn(ajs, '_refillEventGroupNames() {')
const refillCode = stripLineComments(refillFn)
ok(refillFn.length > 150, 'B7 自证：_refillEventGroupNames 切片有效（' + refillFn.length + ' 字符）')
ok(/this\._rawEvents/.test(refillCode), 'B8 重算基于原始事件（this._rawEvents），不是已格式化的展示对象')
ok(/if\s*\(!changed\)\s*return/.test(refillCode),
  'B9 仅当真的补到名字时才 setData（避免无意义重渲染打断正在看的列表）')
ok(/_formatEvents\(raw\)/.test(refillCode), 'B10 重算走同一个 _formatEvents（不另写一套格式化）')

ok(/this\._rawEvents\s*=\s*eventsRes\.value\.data\.events/.test(ajs),
  'B11 loadDashboard 保存原始事件到 _rawEvents（重算的前提）')

const glFn = sliceFn(ajs, 'async loadGroupList(silent) {')
const glCode = stripLineComments(glFn)
ok(glFn.length > 500, 'B12 自证：loadGroupList 切片有效（' + glFn.length + ' 字符）')
ok(/this\._refillEventGroupNames\(\)/.test(glCode),
  'B13 loadGroupList 成功后触发重算（群列表晚于 dashboard 到货，不重算就永远是 ID）')

// ═══════════════════════════════════════════════════════════════════════════
console.log('\n──────────────────────────────────────────────────────')
if (!fails.length) {
  console.log('✅ verify-admin-event-groupname：' + pass + '/' + pass + ' 全部通过')
  process.exit(0)
} else {
  console.log('❌ verify-admin-event-groupname：' + fails.length + ' 项失败（通过 ' + pass + '）')
  fails.forEach(f => console.log('   · ' + f))
  process.exit(1)
}
