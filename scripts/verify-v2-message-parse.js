// 校验 v2 三类消息事件的解析逻辑（cloudfunctions/qq-bot-webhook/message_parse.js）
// 用官方文档示例断言 extractMessageText / cleanContent / parseMessageScene 的输出。
// 运行：node scripts/verify-v2-message-parse.js
const path = require('path')
const mp = require(path.join(__dirname, '..', 'cloudfunctions', 'qq-bot-webhook', 'message_parse.js'))

let pass = 0, fail = 0
function check(name, got, expect) {
  const ok = got === expect
  console.log((ok ? '✅' : '❌') + ' ' + name + (ok ? '' : '\n    期望: ' + JSON.stringify(expect) + '\n    实际: ' + JSON.stringify(got)))
  if (ok) pass++; else fail++
}

// ── 官方文档示例 ──
const c2cText = {
  id: 'ROBOT1.0_aaaa', content: '你好，今天有什么推荐的活动吗？', message_type: 0,
  author: { id: 'A1', user_openid: 'A1', username: '' }, message_scene: { source: 'default', ext: ['msg_idx=REFIDX_A=='] },
  timestamp: '2026-07-21T10:00:00+08:00'
}
const c2cArk = {
  id: 'ROBOT1.0_bbbb', content: '[卡片消息] 小程序\n摘要: [每日打卡]快来完成今日学习打卡', message_type: 3,
  ark_data: { ark_type: 'miniapp', ark_name: '小程序', prompt: '[每日打卡]快来完成今日学习打卡',
    fields: { title: '快来完成今日学习打卡', source: '学习助手', tag: '微信小程序' } },
  author: { id: 'B2', user_openid: 'B2', username: '' }, message_scene: { source: 'default', ext: ['msg_idx=REFIDX_B=='] },
  timestamp: '2026-07-21T10:01:00+08:00'
}
const c2cRef = {
  id: 'ROBOT1.0_cccc', content: '这个建议很有帮助，谢谢你！', message_type: 103,
  msg_elements: [{ msg_idx: 'REFIDX_X==', message_type: 103, content: '每天坚持阅读半小时，一个月后你会发现自己的变化' }],
  author: { id: 'C3', user_openid: 'C3', username: '' },
  message_scene: { source: 'default', ext: ['ref_msg_idx=REFIDX_X==', 'msg_idx=REFIDX_C=='] },
  timestamp: '2026-07-21T10:02:00+08:00'
}
const groupText = {
  id: 'ROBOT1.0_dddd', content: '/今日天气', group_openid: 'G1', message_type: 0,
  author: { id: 'A1', member_openid: 'A1', member_role: 'member', username: '小明' },
  message_scene: { source: 'default', ext: ['msg_idx=REFIDX_D==', 'auth_token=TOKEN_D'] }, timestamp: '2026-07-21T08:00:00+08:00'
}
const groupAt = {
  id: 'ROBOT1.0_eeee', content: ' /今日天气 ', group_openid: 'G1', message_type: 0,
  author: { id: 'A1', member_openid: 'A1', member_role: 'owner', username: '小红' },
  message_scene: { source: 'default', ext: ['msg_idx=REFIDX_E==', 'auth_token=TOKEN_E'] }, timestamp: '2026-07-21T10:00:00+08:00'
}
const groupImg = {
  id: 'ROBOT1.0_ffff', content: '分享一张今天的风景照', group_openid: 'G1', message_type: 0,
  author: { id: 'C3', member_openid: 'C3', member_role: 'admin', username: '小华' },
  attachments: [{ content_type: 'image/jpeg', filename: 'photo.jpg', url: 'https://x/y.jpg', width: 1920, height: 1080, size: 256000 }],
  message_scene: { source: 'default', ext: ['msg_idx=REFIDX_F==', 'auth_token=TOKEN_F'] }, timestamp: '2026-07-21T09:30:00+08:00'
}
const groupRefEmpty = {
  id: 'ROBOT1.0_gggg', content: ' ', group_openid: 'G1', message_type: 103,
  msg_elements: [{ content: '=== 消息 1 ===\n[消息内容] 今天的学习计划已完成\n\n=== 消息 2 ===\n[消息内容] 很棒！' }],
  author: { id: 'D4', member_openid: 'D4', member_role: 'owner', username: '小华' },
  message_scene: { source: 'default', ext: ['msg_idx=REFIDX_G==', 'auth_token=TOKEN_G', 'ref_msg_idx=TMP_xxx'] },
  timestamp: '2026-07-21T10:10:00+08:00'
}

// ── extractMessageText ──
check('C2C 文本 → 原样', mp.extractMessageText(c2cText), '你好，今天有什么推荐的活动吗？')
check('C2C ARK → prompt 摘要', mp.extractMessageText(c2cArk), '[每日打卡]快来完成今日学习打卡')
check('C2C 引用 → 引用正文', mp.extractMessageText(c2cRef), '这个建议很有帮助，谢谢你！')
check('群 文本 → 原样', mp.extractMessageText(groupText), '/今日天气')
check('群@ 文本 → 原样(已去@前缀)', mp.extractMessageText(groupAt), '/今日天气')
check('群 图片 → 空(走附件分支)', mp.extractMessageText(groupImg), '分享一张今天的风景照')
check('群 引用空content → 回退 msg_elements', mp.extractMessageText(groupRefEmpty), '=== 消息 1 ===\n[消息内容] 今天的学习计划已完成\n\n=== 消息 2 ===\n[消息内容] 很棒！')

// ── cleanContent（去 @机器人 标记）──
check('cleanContent 去 <@!openid>', mp.cleanContent('<@!abc> 帮助', 'group'), '帮助')
check('cleanContent 去 <@openid>', mp.cleanContent('<@abc> 帮助', 'group'), '帮助')
check('cleanContent 保留普通文本', mp.cleanContent('今日天气', 'group'), '今日天气')

// ── parseMessageScene ──
const sc = mp.parseMessageScene(groupText.message_scene)
check('parseMessageScene msgIdx', sc.msgIdx, 'REFIDX_D==')
const scG = mp.parseMessageScene(groupRefEmpty.message_scene)
check('parseMessageScene refMsgIdx', scG.refMsgIdx, 'TMP_xxx')
check('parseMessageScene authToken', scG.authToken, 'TOKEN_G')
check('parseMessageScene 无 scene → 空', mp.parseMessageScene(undefined).msgIdx, '')

// ── 边界 ──
check('extractMessageText 无参数 → 空', mp.extractMessageText(null), '')
check('extractMessageText 未知类型 → content', mp.extractMessageText({ content: '随便', message_type: 999 }), '随便')

console.log('\n── 结果：通过 ' + pass + ' / 失败 ' + fail + ' ──')
process.exit(fail ? 1 : 0)
