#!/usr/bin/env node
/**
 * verify-admin-bot-isolation.js
 * ─────────────────────────────────────────────────────────────────────────────
 * 锁死：小程序「后台管理 → 仪表盘」的所有数字与最近事件，必须按**当前激活机器人**
 *       （botAppId）隔离，绝不把其他机器人的数据端到主人面前。
 *
 * 报障原文（2026-10-20，主人附两张截图）：
 *   「消息没有隔绝，把其他机器人的信息显示在这里」+「私聊会话 1313」
 * 实测根因（云端 DB 复核）：
 *   ① admin/recent_events 只按 type 过滤后全表取最新 N 条 ⇒ 同一屏出现两个不同的群
 *      （9335AB…1DF8 属 bot 1903406947；0D1B51…78BF 属 bot 1903408736）。
 *   ② admin/stats 的「私聊会话」数的是 c2c_history **全表**（1313 条，
 *      而当前机器人只有 1215 条）。
 *   ③ admin/stats 的「消息数 / 在线时长」取 dashboard_stats 里 _updateTime 最新的那条，
 *      而那台是 1905499045（食神），根本不是当前机器人。
 *
 * 分组：
 *   A. handleAdminStats —— 三处查询（dashboard_stats / c2c_history / group_events）必须带 bot 过滤
 *   B. handleAdminRecentEvents —— 主源 + 兜底都必须带 bot 过滤
 *   C. 前端把「数据范围」显式标出来（stats.scopeText / .stats-scope）
 *   D. 隔离成立的前提：webhook 侧三类文档确实都写了 bot 归属字段
 *
 * 铁律遵循：
 *   · 每个函数体先「截取 + 自证长度」，再在**函数体内**断言（禁整页 grep 计数）——
 *     否则别处的同名写法会让断言假绿/假红。
 *   · 否定断言（「不得出现 X」）必配自证项 A0/B0：证明切片真的切到了目标函数，
 *     且切片里确实扫到了足够多的行；正则写错导致 100% 恒绿的情况必须能被发现。
 *   · 先剔行注释再扫，避免本次自己写的注释里引用旧写法造成假红。
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const API = path.join(ROOT, 'cloudfunctions/qq-bot-api/index.js')
const HOOK = path.join(ROOT, 'cloudfunctions/qq-bot-webhook/index.js')
const WXML = path.join(ROOT, 'miniprogram/pages/admin/admin.wxml')
const WXSS = path.join(ROOT, 'miniprogram/pages/admin/admin.wxss')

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

/** 从 `header` 开始按大括号配对截出完整函数体（含 header 行）。找不到返回 '' */
function sliceFn(src, header) {
  const i = src.indexOf(header)
  if (i < 0) return ''
  const start = src.indexOf('{', i)
  if (start < 0) return ''
  let depth = 0
  for (let j = start; j < src.length; j++) {
    const c = src[j]
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return src.slice(i, j + 1)
    }
  }
  return ''
}

/** 剔掉整行注释（`//` 开头），避免注释里引用旧写法造成否定断言假红 */
function stripLineComments(body) {
  const lines = body.split('\n')
  const kept = lines.filter(l => !/^\s*\/\//.test(l))
  return kept.join('\n')
}

const api = read(API)
const hook = read(HOOK)
const wxml = read(WXML)
const wxss = read(WXSS)

// ═══════════════════════════════════════════════════════════════════════════
console.log('\nA. handleAdminStats —— 每个统计查询都必须带当前机器人过滤')
// ═══════════════════════════════════════════════════════════════════════════
const statsFn = sliceFn(api, 'async function handleAdminStats(event)')
ok(statsFn.length > 1500, 'A0 自证：截到 handleAdminStats 函数体（' + statsFn.length + ' 字符，需 > 1500）')
const statsCode = stripLineComments(statsFn)
ok(statsCode.split('\n').length > 60,
  'A0b 自证：剔注释后仍有 > 60 行可扫（实际 ' + statsCode.split('\n').length + ' 行）')

// A1 dashboard_stats 必须按 _botAppId 收口（正例）
ok(/db\.collection\(COL_DASHBOARD\)\s*\n?\s*\.where\(\{\s*_botAppId:\s*statsAppId/.test(statsCode),
  'A1 dashboard_stats 查询带 where({_botAppId: statsAppId})（不再取「最近活跃的任意机器人」）')
// A2 🚫 不得再出现「无 where 直接 orderBy 取最新」的旧写法
ok(!/db\.collection\(COL_DASHBOARD\)\s*\n?\s*\.orderBy\(/.test(statsCode),
  'A2 🚫 dashboard_stats 不得无过滤直接 orderBy（旧写法 = 串数据）')
// A3 c2c_history 必须带 bot 过滤
ok(/db\.collection\(COL_C2C_HISTORY\)\.where\(_botMatchWhere\(statsAppId\)\)\.count\(\)/.test(statsCode),
  'A3 c2c_history（私聊会话）按 _botMatchWhere(statsAppId) 计数')
// A4 🚫 不得全表 count
ok(!/collection\(['"]c2c_history['"]\)\.count\(\)/.test(statsCode) &&
   !/collection\(COL_C2C_HISTORY\)\.count\(\)/.test(statsCode),
  'A4 🚫 c2c_history 不得全表 count()（1313 那条就是全表合计）')
// A5 消息数真实统计且带 bot 过滤
ok(/db\.collection\(COL_EVENTS\)\.where\(\{\s*botAppId:\s*statsAppId \|\| '__no_bot__',\s*type:\s*'MSG_SEND'\s*\}\)/.test(statsCode),
  'A5 消息总数按「本机器人 MSG_SEND 事件」真实统计（带 botAppId 过滤）')
ok(/totalMessages:\s*\(msgRes\.value/.test(statsCode),
  'A5b totalMessages 取 msgRes + c2cRes 的真实计数')
// A6 🚫 不得再读那三个「无人写入」的字段覆盖消息数
ok(!/stats\.totalMessages\s*=\s*\(d\.messageCount/.test(statsCode),
  'A6 🚫 不得再用 dashboard_stats.messageCount/groupMessageCount/c2cMessageCount（全仓无写入方，恒 0）')
// A7 数据范围文案
ok(/scopeText:\s*statsBotName/.test(statsCode),
  'A7 返回 stats.scopeText（前端标注「仅统计 XXX」）')
ok(/_resolveActiveBot\(event\)/.test(statsCode),
  'A7b 机器人身份仍由服务端 _resolveActiveBot 解析（前端不传 appId）')

// ═══════════════════════════════════════════════════════════════════════════
console.log('\nB. handleAdminRecentEvents —— 主源与兜底都必须带当前机器人过滤')
// ═══════════════════════════════════════════════════════════════════════════
const evFn = sliceFn(api, 'async function handleAdminRecentEvents(event)')
ok(evFn.length > 400, 'B0 自证：截到 handleAdminRecentEvents 函数体（' + evFn.length + ' 字符，需 > 400）')
const evCode = stripLineComments(evFn)
ok(evCode.split('\n').length > 20,
  'B0b 自证：剔注释后仍有 > 20 行可扫（实际 ' + evCode.split('\n').length + ' 行）')

ok(/_botMatchWhere\(evBotAppId\)/.test(evCode),
  'B1 事件查询条件由 _botMatchWhere(evBotAppId) 生成')
ok(/db\.collection\(['"]group_events['"]\)\s*\n?\s*\.where\(evWhere\)/.test(evCode),
  'B2 group_events 用合成条件 evWhere（含 botAppId）查询')
ok(!/\.where\(\{\s*type:\s*_\.in\(/.test(evCode),
  'B3 🚫 不得再「只按 type 过滤」全表取事件（旧写法 = 混入别家机器人的群事件）')
ok(/botAppId:\s*evBotAppId \|\| '__no_bot__'/.test(evCode),
  'B4 bot_logs 兜底同样按 botAppId 过滤')
ok(!/\.where\(\{\s*level:\s*'ERROR'\s*\}\)/.test(evCode),
  'B5 🚫 兜底不得裸查 level=\'ERROR\'（会把所有机器人的错误日志端出来）')

// ═══════════════════════════════════════════════════════════════════════════
console.log('\nC. 前端：把「数据范围」显式标出来')
// ═══════════════════════════════════════════════════════════════════════════
const statsCard = (function () {
  const i = wxml.indexOf('class="card stats-card"')
  if (i < 0) return ''
  const j = wxml.indexOf('</view>\n      </view>', i)
  return j > 0 ? wxml.slice(i, j) : wxml.slice(i, i + 1200)
})()
ok(statsCard.length > 300, 'C0 自证：截到统计卡片区块（' + statsCard.length + ' 字符，需 > 300）')
ok(/\{\{stats\.scopeText\}\}/.test(statsCard),
  'C1 统计卡片渲染 stats.scopeText')
ok(/class="card-sub stats-scope"/.test(statsCard),
  'C1b 使用 .card-sub.stats-scope（不新增孤立类名）')
ok(/^\.stats-scope\s*\{/m.test(wxss) &&
   /^\.stats-scope\s*\{[\s\S]*?white-space:\s*nowrap/m.test(wxss) &&
   /^\.stats-scope\s*\{[\s\S]*?text-overflow:\s*ellipsis/m.test(wxss),
  'C2 wxss 定义 .stats-scope（nowrap + ellipsis，长昵称不挤压标题）')
ok(/仅统计 /.test(api),
  'C3 文案「仅统计 …」由云函数给出（不在 WXML 里拼字符串）')

// ═══════════════════════════════════════════════════════════════════════════
console.log('\nD. 隔离成立的前提：webhook 侧三类文档都写了 bot 归属字段')
// ═══════════════════════════════════════════════════════════════════════════
ok(/type:\s*'MSG_SEND',\s*\n\s*botAppId:\s*appId/.test(hook),
  'D1 group_events 的 MSG_SEND 写入带 botAppId: appId（A2/B2 的过滤才有数据可命中）')
ok(/db\.collection\(COL_C2C_HISTORY\)\.add\(\{\s*\n\s*data:\s*\{\s*\n\s*botAppId:\s*appId/.test(hook),
  'D2 c2c_history 收件写入带 botAppId: appId')
ok(/const init = \{ _botAppId: appId/.test(hook) && /_botAppId: appId,\s*\n\s*status: 'online'/.test(hook),
  'D3 dashboard_stats 创建/心跳写入带 _botAppId: appId')

// ═══════════════════════════════════════════════════════════════════════════
console.log('\n' + '─'.repeat(70))
if (fails.length === 0) {
  console.log('✅ verify-admin-bot-isolation：' + pass + '/' + (pass) + ' 全部通过')
  process.exit(0)
} else {
  console.log('❌ verify-admin-bot-isolation：' + pass + ' 通过，' + fails.length + ' 失败')
  fails.forEach(f => console.log('   · ' + f))
  process.exit(1)
}
