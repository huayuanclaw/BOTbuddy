// 守卫：单聊 / 群聊 / 频道私信三个聊天页的「消息气泡撤回」
// node scripts/verify-chat-message-recall.js
//
// 官方文档真源（2026-12-12）：
//   C2C  DELETE /v2/users/{user_openid}/messages/{message_id}   超过 2 分钟不可撤回（40064004）
//   群   DELETE /v2/groups/{group_openid}/messages/{message_id} 同上；普通成员只能撤自己发的（40062003）
//   私信 DELETE /dms/{guild_id}/messages/{message_id}           channel/op dms_recall
// 判据全部读源断言，并配变异翻红：任何一处被改掉都必须有一条变红。
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ok  ' + name) }
  else { fail++; console.error('  NG  ' + name + (extra ? ' -> ' + extra : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function mutate(src, from, to) {
  if (src.indexOf(from) < 0) return src + '\x00MISS:' + from
  return src.replace(from, to)
}
function mutateAll(src, from, to) {
  if (src.indexOf(from) < 0) return src + '\x00MISS:' + from
  return src.split(from).join(to)
}

const c2cSrc = read('server/src/actions/c2c.js')
const groupsSrc = read('server/src/actions/groups.js')
const channelOpsSrc = read('server/src/actions/channelOps.js')
const qqSrc = read('server/src/qqClient.js')
const channelApiSrc = read('server/src/channelApi.js')
const chatSrc = read('desktop/src/pages/c2c/Chat.page.tsx')
const chatCss = read('desktop/src/pages/c2c/chat.css')

section('A 后端：三个撤回 action 与官方错误码')
ok('A1 c2c/recall 双键归属 + 仅出站 + 2 分钟窗口',
  /reg\('c2c\/recall'[\s\S]{0,900}ownerUserId: user\.uid, botAppId[\s\S]{0,500}direction !== 'out'[\s\S]{0,300}recallableUntil/.test(c2cSrc))
ok('A2 c2c/recall 上游失败时不写 recalled（fail-closed）',
  /reg\('c2c\/recall'[\s\S]*?if \(!r\.ok\) return \{ ok: false[\s\S]{0,400}updateOne/.test(c2cSrc))
ok('A3 group/recall 调官方 DELETE 且失败不伪造成功',
  /reg\('group\/recall'[\s\S]{0,600}qq\.recallGroupMessage[\s\S]{0,300}platformResult/.test(groupsSrc))
ok('A4 channel/op 的 dms_recall 走官方私信撤回客户端',
  /case 'dms_recall':[\s\S]{0,300}cap\.recallDmsMessage/.test(channelOpsSrc))
ok('A5 C2C 官方路径 /v2/users/{openid}/messages/{id}',
  qqSrc.includes("'/v2/users/' + targetOpenid + '/messages/' + messageId"))
ok('A6 群聊官方路径 /v2/groups/{openid}/messages/{id}',
  qqSrc.includes("'/v2/groups/' + groupOpenid + '/messages/' + messageId"))
ok('A7 频道私信官方路径 /dms/{guild_id}/messages/{id}',
  channelApiSrc.includes("'/dms/' + idOf(dmsGuildId, 'dmsGuildId')") &&
  channelApiSrc.includes("'/messages/' + idOf(messageId, 'messageId', 160)"))
ok('A8 官方错误码齐全（306009/40061002/40064004/40064009/40064010）',
  ['306009', '40061002', '40064004', '40064009', '40064010'].every(c => qqSrc.includes(c + ':')))
ok('A9 群消息列表透出官方 messageId 而非只用本地 id',
  /messageId: String\(r\.msgId \|\| ''\)/.test(groupsSrc))
ok('A10 群消息 _canRecall 按 out + 官方 ID + 2 分钟预判（不冒充官方终判）',
  /_canRecall: r\.direction === 'out' && !!r\.msgId && \(Date\.now\(\) - timeOf\(r\)\) <= 120000/.test(groupsSrc))
ok('A11 C2C 撤回检查 HTTP 状态 + 业务码（4xx 不伪造成功）',
  /async function recallC2cMessage[\s\S]{0,900}if \(!r\.ok \|\| \(code && String\(code\) !== '0'\)\)[\s\S]{0,300}throw new Error/.test(qqSrc))

section('B 前端：三场景共用的气泡撤回入口')
ok('B1 canRecall 只放行本机器人发出的消息，已撤回的不再显示',
  /canRecall\(m: any\) \{[\s\S]{0,300}m\.direction !== 'out'[\s\S]{0,120}this\.isRecalled\(m\)/.test(chatSrc))
ok('B2 单聊/群聊用服务端 _canRecall，私信用官方 msgId',
  /d\.activeKind === 'friend' \|\| d\.activeKind === 'group'[\s\S]{0,220}return !!m\._canRecall[\s\S]{0,160}d\.activeKind === 'dm'[\s\S]{0,120}return !!m\.msgId/.test(chatSrc))
ok('B3 单聊走 c2c/recall 并传本地 id', /call\('c2c\/recall', \{ id: String\(m\.id \|\| key\) \}\)/.test(chatSrc))
ok('B4 群聊走 group/recall 并传 groupOpenid + 官方 messageId',
  /call\('group\/recall', \{ groupOpenid: String\(d\.activeId \|\| ''\), messageId: String\(m\.messageId \|\| key\) \}\)/.test(chatSrc))
ok('B5 私信走 dms_recall（不是废弃的 dm_recall）',
  /op: 'dms_recall'[\s\S]{0,400}messageId: String\(m\.msgId \|\| ''\)/.test(chatSrc) && !chatSrc.includes("op: 'dm_recall'"))
ok('B6 旧「撤回最近一条」入口也已修正为 dms_recall',
  /recallDm\(\)[\s\S]{0,900}op: 'dms_recall'/.test(chatSrc))
ok('B7 首次点击只确认、二次才真撤回（防误触）',
  /if \(!confirmed\) \{[\s\S]{0,300}recallConfirm: key/.test(chatSrc))
ok('B8 单条 busy 防重复提交',
  /recallBusy: key[\s\S]{0,2000}finally[\s\S]{0,200}recallBusy: ''/.test(chatSrc))
ok('B9 只有官方 ok 才写本地撤回态，失败回显官方错误',
  /if \(!\(r && r\.ok\)\) \{[\s\S]{0,200}撤回失败：[\s\S]{0,400}recalled: true, status: 'recalled'/.test(chatSrc))
ok('B10 已撤回消息显示占位并隐藏原文',
  chatSrc.includes('你撤回了一条消息') && /className=\{ctx\.isRecalled\(m\) \? 'qq-recall-hidden' : undefined\}/.test(chatSrc))
ok('B11 撤回按钮渲染在三个会话共用的消息循环里',
  /d\.msgs\.map\(\(m: any, i: number\)[\s\S]{0,12000}ctx\.canRecall\(m\)/.test(chatSrc))
ok('B12 按钮 hover 显形、确认态常显，前景走语义变量',
  /\.qq-msg:hover \.qq-recall-btn[\s\S]{0,500}color: var\(--text-2\)/.test(chatCss) &&
  /\.qq-recall-btn\.confirm[\s\S]{0,200}color: var\(--text-1\)/.test(chatCss) &&
  /\.qq-recall-hidden \{ display: none; \}/.test(chatCss))
ok('B13 三场景提示不撒谎：C2C/群写 2 分钟，私信写按官方文档',
  /d\.activeKind === 'dm' \? '按官方文档撤回这条私信' : '撤回这条消息（官方限发出后 2 分钟内）'/.test(chatSrc))

section('C 变异翻红')
ok('M1 去掉 C2C 的 2 分钟校验 → A1 翻红',
  !/reg\('c2c\/recall'[\s\S]{0,900}ownerUserId: user\.uid, botAppId[\s\S]{0,500}direction !== 'out'[\s\S]{0,300}recallableUntil/.test(
    mutate(c2cSrc, "if (!doc.recallableUntil || new Date() > new Date(doc.recallableUntil)) return { ok: false, code: 400, message: '已超过 2 分钟撤回时限' }", '')))
ok('M2 上游失败仍写成功 → A2 翻红',
  !/reg\('c2c\/recall'[\s\S]*?if \(!r\.ok\) return \{ ok: false[\s\S]{0,400}updateOne/.test(
    mutateAll(c2cSrc, 'if (!r.ok) return { ok: false, code: r.configured ? 500 : 503, message: r.error }', '')))
ok('M3 群列表不再透出 messageId → A9 翻红',
  !/messageId: String\(r\.msgId \|\| ''\)/.test(mutate(groupsSrc, "messageId: String(r.msgId || ''),", '')))
ok('M4 群撤回改成假成功 → A3 翻红',
  !/reg\('group\/recall'[\s\S]{0,600}qq\.recallGroupMessage/.test(
    mutate(groupsSrc, 'const r = await qq.recallGroupMessage(gid, mid)', 'const r = { ok: true }')))
ok('M5 dms_recall 改回 dm_recall → B5 翻红',
  !/op: 'dms_recall'[\s\S]{0,400}messageId: String\(m\.msgId \|\| ''\)/.test(
    mutateAll(chatSrc, "op: 'dms_recall',", "op: 'dm_recall',")))
ok('M6 去掉「只撤自己的消息」 → B1 翻红',
  !/canRecall\(m: any\) \{[\s\S]{0,300}m\.direction !== 'out'/.test(
    mutate(chatSrc, "if (!m || m.direction !== 'out' || this.isRecalled(m)) return false", 'if (!m) return false')))
ok('M7 取消二次确认直接撤 → B7 翻红',
  !/if \(!confirmed\) \{[\s\S]{0,300}recallConfirm: key/.test(
    mutate(chatSrc, 'if (!confirmed) {', 'if (false) {')))
ok('M8 失败也写撤回态 → B9 翻红',
  !/if \(!\(r && r\.ok\)\) \{[\s\S]{0,200}撤回失败：/.test(
    mutate(chatSrc, "this.setData({ err: '撤回失败：' + String((r && r.message) || '未知错误') })", '')))
ok('M9 已撤回不再隐藏原文 → B10 翻红',
  !/\.qq-recall-hidden \{ display: none; \}/.test(
    mutate(chatCss, '.qq-recall-hidden { display: none; }', '.qq-recall-hidden { display: block; }')))
ok('M11 C2C 撤回不查 HTTP 状态 → A11 翻红',
  !/async function recallC2cMessage[\s\S]{0,900}if \(!r\.ok \|\| \(code && String\(code\) !== '0'\)\)/.test(
    mutateAll(qqSrc, "if (!r.ok || (code && String(code) !== '0')) {", 'if (false) {')))
ok('M10 官方错误码删一项 → A8 翻红',
  !['306009', '40061002', '40064004', '40064009', '40064010'].every(c =>
    mutate(qqSrc, "40064010: '该消息已由本机器人撤回（官方 40064010）：无法重复撤回',", '').includes(c + ':')))

console.log('\n合计：' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail ? 1 : 0)
