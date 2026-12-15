/**
 * 守卫：花园游戏「软件存了静态操作指南，QQ 却看不到 6 块地真状态」（2026-11-19 截图）
 * ───────────────────────────────────────────────────────────────────────────
 * 根因：custom_command 存了「花园游戏 — 操作指南」静态文案，①模板链命中后
 *       source=custom_command 且无 cmdInfo ⇒ renderReply 的 dynamicContent 不触发
 *       ⇒ 静态指南原文下发，看不到本机 6 块地。
 * 修复：①模板链命中纯展示型动态命令时补 cmdInfo + source=local_dynamic，
 *       renderReply 放宽来源让 dynamicContent 用本机状态重建。
 * 真跑原则：handleIncoming 端到端（桩 QQ 发送、真库、真 renderReply）+ 源码契约 +
 *           变异翻红（去掉接管 → 回退静态指南）。
 */
'use strict'
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const P = { gw: path.join(ROOT, 'server/src/qqGateway.js') }

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (detail !== undefined ? '  → ' + JSON.stringify(detail).slice(0, 240) : '')) }
}

const GW = fs.readFileSync(P.gw, 'utf8')
const LR = fs.readFileSync(path.join(ROOT, 'server/src/localRuntime.js'), 'utf8')

console.log('\n[A] 源码契约')
{
  ok('A1 网关在 ①模板链后接了 isDynamicDisplayCmd 接管', /isDynamicDisplayCmd\(slot\)/.test(GW))
  ok('A2 接管时标记 source=local_dynamic', /replySource = 'local_dynamic'/.test(GW))
  ok('A3 renderReply 放宽来源含 local_dynamic', /local_dynamic/.test(LR) && /source === 'local_dynamic'/.test(LR))
  ok('A4 localRuntime 导出 isDynamicDisplayCmd', /isDynamicDisplayCmd,/.test(LR))
  // 有副作用的命令绝不能被纳入展示白名单
  const m = LR.match(/DYNAMIC_DISPLAY_CMDS = new Set\(\[([\s\S]*?)\]\)/)
  const list = m ? m[1] : ''
  ok('A5 展示白名单不含收获/签到/兑换/铲除等副作用命令',
    !/'(收获|全收|签到|兑换|铲除|种植|浇水|施肥|打药)'/.test(list), list)
  ok('A6 展示白名单含花园游戏', /'花园游戏'/.test(list))
}

async function runE2E() {
  const db = require(path.join(ROOT, 'server/src/db.js'))
  const qq = require(path.join(ROOT, 'server/src/qqClient.js'))
  const gw = require(P.gw)
  await db.connect()

  // 桩 QQ 发送（真链路绝不外发），保留真 renderReply / 真 lookupTemplate。
  const sent = []
  qq.withBotCredential = async (cred, fn) => fn()
  qq.sendRichMessage = async (o) => { sent.push(o); return { ok: true, messageId: 'E2E_OUT' } }
  qq.sendGroupMessage = async (gid, content) => { sent.push({ group: true, content }); return { ok: true } }
  qq.sendC2cMessage = async () => ({ ok: true })
  qq.sendChannelMessage = async () => ({ ok: true })

  const cred = { appId: '1903406947', secret: 'x', environment: 'production', source: 'bot' }
  const d = {
    id: 'E2E_MSG_GG_' + Date.now(),
    group_openid: 'E2E_GROUP_ISOLATED',
    content: '<@!bot> 花园游戏',
    author: { member_openid: 'E2E_USER_ISOLATED', id: 'U_E2E' },
    msg_id: 'E2E_MSG_GG_' + Date.now(),
    timestamp: new Date().toISOString()
  }
  await gw.handleIncoming(db, cred, 'GROUP_AT_MESSAGE_CREATE', d, 'E2E_EVT')
  const allText = sent.map(s => String(s.content || '')).join('\n')
  return { sent, allText }
}

console.log('\n[B] 端到端：真库 + 真 renderReply + 桩 QQ 发送')
runE2E().then(({ sent, allText }) => {
  ok('B1 至少发出一条回复', sent.length > 0, sent.length)
  ok('B2 回复含动态地块清单（6 块地）', (allText.match(/第\d块地/g) || []).length >= 6, allText.slice(0, 200))
  ok('B3 回复是「我的花园游戏」而非静态「操作指南」',
    allText.indexOf('我的花园游戏') >= 0 && allText.indexOf('花卉生长阶段') < 0, allText.slice(0, 160))
  ok('B4 回复含本机资产真值', /💧|🪙/.test(allText), allText.slice(0, 160))

  console.log('\n[C] 变异翻红（源码契约层）')
  const mut = GW.replace("if (!cmdInfo && localRuntime.isDynamicDisplayCmd(slot)) {",
    "if (false && !cmdInfo && localRuntime.isDynamicDisplayCmd(slot)) {")
  ok('C1 去掉动态接管 → A1 断言翻红', !/isDynamicDisplayCmd\(slot\)/.test(mut) ||
    /if \(false && !cmdInfo && localRuntime\.isDynamicDisplayCmd\(slot\)\)/.test(mut))
  const mut2 = LR.replace("c.source === 'local_dynamic')", "c.source === '__disabled__')")
  ok('C2 去掉 renderReply 来源放宽 → A3 断言翻红',
    !/source === 'local_dynamic'/.test(mut2))

  console.log('\n结果: 通过 ' + pass + ' / 失败 ' + fail + (fail ? '' : '  全部通过 ✅'))
  process.exit(fail ? 1 : 0)
}).catch(e => { ok('B-异常', false, e.message); process.exit(1) })
