// 守卫：P2（频道 / 富媒体 / 单聊）桌面移植的「全链路契约锁」。
// 运行：node desktop/scripts/verify-desktop-p2.js
// 设计原则（沿用项目守卫铁律）：
//   ① 先断言「提取数 > 0」，否则一切断言都在空串上跑 ⇒ 假绿。
//   ② 锚在真实持有该字符串的文件/位置上，不用裸 basename includes。
//   ③ 锁「前端调用的 action」与「后端注册的 action」双向对齐，不只是数文件存在。
//   ④ 锁会反复咬人的铁律：openid 绝不 urlencode、订阅编辑不带 targetGroups。
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '../..')
const D = path.join(ROOT, 'desktop/src')
const S = path.join(ROOT, 'server/src')

let pass = 0, fail = 0
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✅ ' + msg) }
  else { fail++; console.log('  ❌ ' + msg) }
}
function read(p) { try { return fs.readFileSync(p, 'utf8') } catch (e) { return '' } }
// 行尾自适应（项目内 api/group_tools、channel.wxss 是 CRLF）
function lines(p) { return read(p).split(/\r?\n/) }

const main = read(path.join(D, 'main.tsx'))
const chan = read(path.join(D, 'pages/channel/Channel.page.tsx'))
const media = read(path.join(D, 'pages/media/Media.page.tsx'))
const c2c = read(path.join(D, 'pages/c2c/C2c.page.tsx'))
const slices = read(path.join(D, 'lib/slices.ts'))
const idx = read(path.join(S, 'actions/index.js'))
const actChan = read(path.join(S, 'actions/channel.js'))
const actMedia = read(path.join(S, 'actions/media.js'))
const actC2c = read(path.join(S, 'actions/c2c.js'))
const actTasks = read(path.join(S, 'actions/tasks.js'))
const groups = read(path.join(S, 'actions/groups.js'))
// 2026-11-13：按官方 OpenAPI 文档新增的独立 action 域，必须纳入注册清单扫描，
// 否则前端调用 channel/official_info 会被误报「缺后端实现」（守卫滞后于实现）。
const actOfficial = read(path.join(S, 'actions/officialInfo.js'))
const qqClient = read(path.join(S, 'qqClient.js'))
const db = read(path.join(S, 'db.js'))

console.log('\n=== A. 页面与路由（先自证提取数 > 0）===')
const pages = [
  ['channel', chan], ['media', media], ['c2c', c2c]
]
for (const [name, src] of pages) {
  ok(src.length > 2000, name + ' 页面源码非空（' + src.length + ' 字符）')
  ok(/Page\(\{/.test(src), name + ' 使用 Page() 运行时')
  ok(/render\s*\(\s*ctx\s*:/.test(src) || /render\s*\(ctx\s*\)/.test(src), name + ' 提供 render(ctx) 视图')
  ok(main.indexOf("registerRoute('/" + name + "'") >= 0, 'main.tsx 注册 /' + name + ' 路由')
  ok(new RegExp("import \\{ [A-Za-z0-9]*Page \\} from '@/pages/" + name + "/").test(main), 'main.tsx import ' + name + ' 页面')
  ok(slices.indexOf("path: '/" + name + "'") >= 0, 'slices.ts 主导航含 ' + name)
}

console.log('\n=== B. 后端 action 模块与注册 ===')
for (const [name, src] of [['channel', actChan], ['media', actMedia], ['c2c', actC2c]]) {
  ok(src.length > 1000, 'actions/' + name + '.js 非空（' + src.length + ' 字符）')
  ok(/function regAll\(reg\)/.test(src), 'actions/' + name + '.js 导出 regAll')
  ok(idx.indexOf("require('./" + name + "').regAll(reg)") >= 0, 'actions/index.js 注册 ' + name + ' 模块')
}

console.log('\n=== C. 前端调用的 action ↔ 后端注册（全链路契约锁）===')
// 收集三个页面里所有 call/callWithLoading/callAuto('xxx' 的 action 名
const used = new Set()
for (const [, src] of pages) {
  const re = /call(?:WithLoading|Auto)?\(\s*['"]([a-z0-9_/]+)['"]/g
  let m
  while ((m = re.exec(src)) !== null) used.add(m[1])
}
ok(used.size >= 10, '三页共提取到 ' + used.size + ' 个 action 调用（>0 且覆盖主干）')

// 收集后端所有 reg('xxx' 注册的 action
const registered = new Set()
for (const src of [idx, groups, actChan, actMedia, actC2c, actTasks, actOfficial, read(path.join(S, 'actions/subscribe.js')), read(path.join(S, 'actions/admin.js')), read(path.join(S, 'actions/channelOps.js'))]) {
  const re = /reg\(\s*['"]([a-z0-9_/]+)['"]/g
  let m
  while ((m = re.exec(src)) !== null) registered.add(m[1])
}
ok(registered.size >= 30, '后端共注册 ' + registered.size + ' 个 action')
// 真 dispatch 自证：正则扫到不等于真的注册成功（可能只在注释/字符串里）。
// 直接加载 actions/index.js 拿 handlers，验证两个官方获取 action 都是可调用函数且不在 PUBLIC。
{
  const actions = require(path.join(S, 'actions/index.js'))
  ok(actOfficial.indexOf("reg('group/official_info'") >= 0 && actOfficial.indexOf("reg('channel/official_info'") >= 0,
    'officialInfo.js 源码真注册了两个官方获取 action')
  ok(idx.indexOf("require('./officialInfo').regAll(reg)") >= 0,
    'actions/index.js 真接入 officialInfo.regAll（不是只建文件没打通入口）')
  ok(typeof actions.handlers['group/official_info'] === 'function' &&
     typeof actions.handlers['channel/official_info'] === 'function' &&
     actions.PUBLIC.indexOf('group/official_info') < 0 &&
     actions.PUBLIC.indexOf('channel/official_info') < 0,
    '真 dispatch：两个官方 action 可调用且都是登录态（不在 PUBLIC）')
  // 2026-11-16：频道真实能力入口 channel/op（发送格式 / 撤回 / 子频道增删改 / 成员 / 禁言 / 私信 / 能力矩阵）
  ok(idx.indexOf("require('./channelOps').regAll(reg)") >= 0,
    'actions/index.js 真接入 channelOps.regAll（新频道域不是只建文件没入口）')
  ok(typeof actions.handlers['channel/op'] === 'function' && actions.PUBLIC.indexOf('channel/op') < 0,
    '真 dispatch：channel/op 可调用且是登录态（不在 PUBLIC）')
}

const missing = [...used].filter(a => !registered.has(a))
ok(missing.length === 0, '前端调用的 action 全部有后端实现' + (missing.length ? '（缺：' + missing.join(', ') + '）' : ''))

// 三页各自的标志性 action 必须真实存在（防止上面集合统计被空串掩护）
ok(registered.has('channel/list') && registered.has('channel/post_op') && registered.has('channel/perm_op') && registered.has('task/list'), '频道域关键 action 齐全')
ok(registered.has('media/search') && registered.has('media/send_url') && registered.has('media/upload_rich'), '富媒体域关键 action 齐全')
ok(registered.has('c2c/history') && registered.has('c2c/inbox') && registered.has('c2c/send') && registered.has('c2c/recall'), '单聊域关键 action 齐全')

console.log('\n=== D. 铁律锁（会反复咬人的）===')
// D1 openid 绝不 urlencode（含 + / =，编码后 @ 不上且零报错）
ok(!/encodeURIComponent\(\s*targetOpenid\s*\)/.test(qqClient), 'qqClient 未对 openid 做 encodeURIComponent')
ok(/\/v2\/users\/'\s*\+\s*targetOpenid\s*\+\s*'\/messages/.test(qqClient), '单聊消息端点直接拼原始 openid')
// D2 订阅「编辑内容」只提交 {id, source}：频道 push Tab 只允许 targetChannels，绝不带 targetGroups
ok(!/targetGroups\s*:/.test(chan), '频道页不向 task/update 传 targetGroups（避免单群模型覆盖原目标）')
ok(/targetChannels:\s*chans/.test(chan), '频道页加入/移出只提交 targetChannels')
ok(/if \(payload\.source !== undefined && payload\.source/.test(actTasks) && /if \(!Object\.keys\(set\)\.length\) return fail/.test(actTasks), 'task/update 后端用白名单只更新允许字段')
// D3 权限文案铁律：应用级未开放严禁写「未获授权／请去授权」
ok(/应用级未开放/.test(chan) || /平台未向本应用开放/.test(db), '接口权限页/种子含「应用级未开放」合规文案')
ok(!/未获授权|请去授权/.test(chan), '权限页未出现「未获授权/请去授权」违规文案')
// D4 msg_type=8 图文卡片一条出图+文 ⇒ content 必须空、不得附带 imageUrl 再发一条
// 锚在真正持有该逻辑的 qqClient.sendC2cMessage（而非页面文案），防止「注释里写了就绿」。
const sendFn = qqClient.slice(qqClient.indexOf('async function sendC2cMessage'), qqClient.indexOf('// 撤回单聊消息'))
ok(sendFn.length > 200, 'qqClient 中成功切出 sendC2cMessage 函数体（' + sendFn.length + ' 字符，防止空串假绿）')
ok(/msgType === 'card' \? 8 : 0/.test(sendFn), 'card → msg_type=8 单条图文卡片')
ok(/msgType === 'text' \? content : ''/.test(sendFn), 'markdown/card 下 content 为空（22006 铁律）')
ok(!/imageUrl/.test(sendFn), '卡片发送未附带 imageUrl（否则退回「图一条+文一条」双发）')
// D5 归属双键隔离：三个模块都带 ownerUserId + botAppId
for (const [name, src] of [['channel', actChan], ['c2c', actC2c]]) {
  ok(/ownerUserId: user\.uid/.test(src) && /botAppId: user\.botAppId/.test(src), name + ' action 使用 {ownerUserId, botAppId} 双键隔离')
}

console.log('\n=== E. wx shim 覆盖（新页未引入未实现 API）===')
const wxIndex = read(path.join(D, 'wx/index.ts'))
const wxUsed = new Set()
for (const [, src] of pages) {
  const re = /wx\.([a-zA-Z]+)\s*\(/g
  let m
  while ((m = re.exec(src)) !== null) wxUsed.add(m[1])
}
const wxMissing = [...wxUsed].filter(n => !new RegExp('\\b' + n + '\\s*[(:=]').test(wxIndex))
ok(wxMissing.length === 0, '三页用到的 wx.* API 均已在仿真层实现' + (wxMissing.length ? '（缺：' + wxMissing.join(', ') + '）' : ''))

console.log('\n' + (fail ? '[FAIL] ' + fail + ' 项未通过 / 共 ' + (pass + fail) + ' 项' : '[PASS] ' + pass + '/' + (pass + fail) + ' 项全部通过'))
process.exit(fail ? 1 : 0)
