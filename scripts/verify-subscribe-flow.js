/**
 * 订阅链路守卫（2026-09-28）
 *   前身 scripts/verify-subscribe-group.js（只覆盖「目标群」）→ 升级为覆盖整条订阅链路。
 *
 * 锁死三类问题：
 *  ① 群里缺「目标群」：小程序 subscribe/index 只读 `app.globalData.currentGroupId`，
 *     而该字段**全仓无任何写入方** ⇒ 永远弹「请先选择群」，页面也没有群选择控件。
 *  ② 云端缺路由：qq-bot-api 原本**没有 subscribe/\* 五个路由**，utils/api 的封装是空壳
 *     ⇒ 选了群也提交不出去。
 *  ③ 名称是空头支票：页面写「不填则自动获取」，后端却只兜底成 `UP主+uid`，**从未真取过昵称**。
 *
 * ⚠️ 断言必须打在**代码**上而不是注释上：本文件与源码注释里都写了反例说明
 *    （如「维护接口不写 lastPushAt」「微博不伪造昵称」），直接对全文做正则会把说明判成违规（假 FAIL）。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const P = (...a) => path.join(ROOT, ...a)

const apiRaw = fs.readFileSync(P('cloudfunctions', 'qq-bot-api', 'index.js'), 'utf8')
const api = apiRaw.replace(/\r\n/g, '\n')
// 🚫 2026-10-08：`pages/subscribe/add`（完整表单页）已移除 —— 能力被订阅中心页的
//    「⚡ 快捷订阅」面板完全覆盖。原以 addJs / addWxml / addWxss 三份源码参与的
//    E / F 两组断言随之退休（改为 E0 反例守卫）。源码备份：_removed_backups/subscribe-add-20261008/
const listJs = read(P('miniprogram', 'pages', 'subscribe', 'index', 'index.js'))
const listWxml = read(P('miniprogram', 'pages', 'subscribe', 'index', 'index.wxml'))
const listWxss = read(P('miniprogram', 'pages', 'subscribe', 'index', 'index.wxss'))
// 🚫 2026-10-10：⏰ 定时内容推送区已抽离为独立子页 pages/subscribe/push/index（路由 `push/index`，
//    **单级**目录：文件就是 push/index.wxml）⇒ 原「I2e 定时推送区输入位」断言在 index 页必然数到 0 个
//    （不是配置面板被删，是它搬走了）。改为读**子页** wxml，断言意图不变。
const pushWxml = read(P('miniprogram', 'pages', 'subscribe', 'push', 'index.wxml'))
const apiJs = read(P('miniprogram', 'utils', 'api.js'))
// ⚠️ P1⑤ 分层后，演示层（含全部 subscribe/* case 与内存态）已由 utils/mock.js
//    迁到分包 mockdemo/mock-demo.js，断言目标是它。
//    （2026-09-29 起主包内已无任何 mock 文件：内置命令目录也搬进了各分包，见 verify-mock-split.js）
const mockJs = read(P('miniprogram', 'mockdemo', 'mock-demo.js'))

let pass = 0, fail = 0
const fails = []
function assert(name, cond, detail) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else { fail++; fails.push(name + (detail ? ' -> ' + detail : '')); console.log('  [FAIL] ' + name + (detail ? ' -> ' + detail : '')) }
}
function has(src, s) { return src.indexOf(s) >= 0 }

// ── 从源码里「整段」抠出函数/方法体（先跳过参数括号，再配平花括号）──
// 🚨 不能直接 indexOf('{') —— 参数默认值 `opts = {}` 会先把 `{}` 的 `{` 骗走，
//    配平立刻收尾 → 提取出空串，且**静默**无声（断言集体假 FAIL 却看着像「代码没写」）。
function balanced(src, i, open, close) {
  let d = 0
  for (let k = i; k < src.length; k++) {
    if (src[k] === open) d++
    else if (src[k] === close) { d--; if (d === 0) return { end: k, text: src.slice(i, k + 1) } }
  }
  return null
}
function extractMethod(src, name) {
  // 🚨 两条分支都必须写全，否则会**静默**提取失败（返回空串 → 相关断言集体假 FAIL，
  //    看上去却像「代码没写」）：① 具名函数声明；② 对象/Page 里的方法简写 ——
  //    后者必须容忍 `async`（如 `async submitQuickSubscribe() {`）。
  const re = new RegExp('function\\s+' + name + '\\s*\\(|(?:^|\\n)\\s*(?:async\\s+)?' + name + '\\s*\\(', 'm')
  const m = re.exec(src)
  if (!m) return ''
  const parenOpen = src.indexOf('(', m.index)
  const par = balanced(src, parenOpen, '(', ')')
  if (!par) return ''
  const brace = src.indexOf('{', par.end)
  if (brace < 0) return ''
  const body = balanced(src, brace, '{', '}')
  if (!body) return ''
  return name + src.slice(parenOpen, par.end + 1) + body.text
}
// 被抠出来的函数体里若引用了**模块级常量**（如 UID_MIN），真跑时必须在作用域里补上，
// 否则 ReferenceError 直接崩掉整个守卫脚本。scope 只补测试所需的常量，不做代码替换。
function makeFn(src, name, scope) {
  const body = extractMethod(src, name)
  if (!body) return null
  const keys = Object.keys(scope || {})
  try { return new Function(...keys, 'return function ' + body)(...keys.map((k) => scope[k])) } catch (_) { return null }
}

// 源码注释剔除（反例守卫专用）
function stripLineComments(src) {
  return src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
}
// 🚨 wxml「输入位计数」必须**先剥 HTML 注释再数**：注释里写「共用一个 `<input>`」这类
//    说明文字会把计数顶高 1，得出「输入框多了」的假结论（守卫自己骗自己）。
//    ⚠️ 剥注释只能放在 _section 切片**之后** —— 区块结束标记本身就是一条 HTML 注释。
function stripHtmlComments(src) {
  return String(src || '').replace(/<!--[\s\S]*?-->/g, '')
}
const apiCode = stripLineComments(api)

console.log('\n================ 订阅链路守卫 ================')

// ══════════ A. 云端：集合与路由注册 ══════════
console.log('\n-- A. 云端：集合与路由注册')
assert('A1 COL_SUBSCRIBES = subscribe_sources', has(api, "const COL_SUBSCRIBES      = 'subscribe_sources'"))
assert('A2 dispatch: subscribe/list', has(api, "case 'subscribe/list':          return await handleSubscribeList(event)"))
assert('A3 dispatch: subscribe/add_bili', has(api, "case 'subscribe/add_bili':      return await handleSubscribeAddBili(event)"))
assert('A4 dispatch: subscribe/add_weibo', has(api, "case 'subscribe/add_weibo':     return await handleSubscribeAddWeibo(event)"))
assert('A5 dispatch: subscribe/toggle', has(api, "case 'subscribe/toggle':        return await handleSubscribeToggle(event)"))
assert('A6 dispatch: subscribe/delete', has(api, "case 'subscribe/delete':        return await handleSubscribeDelete(event)"))
assert('A7 dispatch: subscribe/resolve（本轮新增）', has(api, "case 'subscribe/resolve':       return await handleSubscribeResolve(event)"))
const META_ROUTES = ['subscribe/list', 'subscribe/add_bili', 'subscribe/add_weibo', 'subscribe/toggle', 'subscribe/delete', 'subscribe/resolve']
assert('A8 meta 命令表注册 6 条', META_ROUTES.every((k) => has(api, "{ name: '" + k + "',")))
assert('A9 handler 均已定义', ['handleSubscribeList', 'handleSubscribeAddBili', 'handleSubscribeAddWeibo', 'handleSubscribeToggle', 'handleSubscribeDelete', 'handleSubscribeResolve']
  .every((f) => has(api, 'async function ' + f + '(')))

// ══════════ B. 云端：归属口径（botAppId 单键）/ 写后回读 / 幂等 ══════════
// 归属口径变更（2026-09-28）：查询与判权**只按 botAppId**，不再带 ownerUserId。
//   理由：QQ 端（webhook → cloud.callFunction）没有小程序登录态、拿不到 userId；
//   若查询条件含 ownerUserId，同一条订阅会因入口不同而分裂成两份（比隔离不足更糟）。
//   而 user_bots.appId 在库内全局唯一 ⇒ 只按 botAppId 隔离，在强度上与双键等价。
console.log('\n-- B. 云端：归属口径（botAppId 单键）/ 写后回读 / 幂等')
assert('B1 _subScope 仍写入 ownerUserId（仅作审计留痕）', has(api, 'const u = await _mybotUser(event)') && has(api, 'ownerUserId: (u && u.userId)'))
assert('B2 _subScope 取 botAppId（_activeBotAppId）', has(api, "const appId = await _activeBotAppId(event).catch(() => '')"))
assert('B3 add 用 { data: {...} } 包裹', has(api, 'db.collection(COL_SUBSCRIBES).add({ data })'))
assert('B4 add 后回读确认', has(api, 'db.collection(COL_SUBSCRIBES).doc(r._id).get()') && has(api, "'订阅写入未生效，请重试'"))
assert('B5 toggle 后回读确认', has(api, 'back.data.enabled !== next') && has(api, "'状态更新未生效，请重试'"))
assert('B6 delete 后回读确认', has(api, 'if (back && back.data) return fail('))
// 🚨 2026-10-06 契约变更（目标升级为「群 或 子频道」后）：**目标刻意不进 where**。
//    库里的旧记录（群目标）根本没有 pushTargetType/pushTargetId 字段 ⇒ 塞进 where 会被查漏，
//    用户能对同一个群再订阅出一个「新形态」副本，然后收到双份推送。
//    现口径：where 只查「本 bot + 该源（type + uid）」，目标比对放到 JS 侧按 _subTarget 归一化做
//    （新旧两种形态都认）。所以断言也从「where 含 groupId」翻转为「where 不含任何目标字段」。
assert('B7 幂等：where = botAppId 归属 + 源（type+uid）',
  has(api, '.where(_subWhere(scope, { type, uid }))'))
assert('B7b 🚨 归属条件绝不含 ownerUserId（含则 QQ 端与小程序端订阅分裂）',
  !/\.ownerUserId/.test(extractMethod(api, '_subWhere')))
assert('B7c 🚨 目标字段绝不进 where；判重在 JS 侧按 _subTarget 归一化比对', (() => {
  const body = extractMethod(api, '_subAdd')
  if (!body) return false
  const noTargetInWhere = !/_subWhere\([^)]*\{[^}]*(pushTarget|groupId|groupOpenid)/.test(body)
  const jsDedup = /filter\(function \(r\) \{[\s\S]{0,240}?_subTarget\(r\)[\s\S]{0,240}?t\.id === want\.id/.test(body)
  return noTargetInWhere && jsDedup
})())
assert('B8 停用态重复添加 -> 恢复而非报错', has(api, 'resumed: true') && has(api, "'已恢复该订阅'"))
assert('B9 按 botAppId 判权（越权拦截）',
  has(api, "return fail('无权操作该订阅'") && has(api, "return fail('无权删除该订阅'") &&
  has(api, "!== String(scope.botAppId || '')"))
assert('B10 建集合兜底 _ensureCol', has(api, 'await _ensureCol(COL_SUBSCRIBES)'))
assert('B11 limit 带 orderBy（禁止非确定性取批）', has(api, ".where(where).orderBy('createdAt', 'desc').limit(200)"))

// ── B12+ QQ 端（webhook 跨函数调用，**无 token**）专用路由 ──
// 三条铁律：① 入参带显式 botAppId；② 归属/判权由服务端自己查库（_subScopeByBot）；
//          ③ 绝不接受调用方传 ownerUserId。
assert('B12 QQ 端路由齐全（list / add_bili / add_weibo / toggle_all / toggle / delete）',
  ['subscribe/bot_list', 'subscribe/bot_add_bili', 'subscribe/bot_add_weibo',
    'subscribe/bot_toggle_all', 'subscribe/bot_toggle', 'subscribe/bot_delete']
    .every((r) => has(api, "case '" + r + "'")))
assert('B13 _subScopeByBot 由服务端查 user_bots 反推归属',
  has(api, 'async function _subScopeByBot(event)') &&
  has(api, 'db.collection(COL_USER_BOTS).where({ appId }).limit(1).get()'))
assert('B14 _subScopeByBot 拒绝空 botAppId（不静默回退系统机器人）', has(api, "if (!appId) return null"))
// 判据：函数体内 ownerUserId 只能来自「服务端查库」（r.data[0].ownerUserId），
//       绝不允许同一行同时出现 event 与 ownerUserId（那就是把判权交给了调用方）。
const subScopeSrc = extractMethod(api, '_subScopeByBot')
assert('B15 🚨 绝不从 event 读 ownerUserId（判权不跨信任边界传递）',
  !/event[^\n]*ownerUserId/.test(subScopeSrc) &&
  /ownerUserId = \(r\.data[\s\S]{0,60}ownerUserId\)/.test(subScopeSrc))
assert('B16 toggle_all 批量更新后回读确认（where().update() 匹配 0 条不报错）',
  has(api, "if (!updated) return fail('批量更新未生效，请重试', 500)"))
assert('B17 bot_toggle / bot_delete 复用 token 版实现（不复制第二份逻辑）',
  has(api, 'return await handleSubscribeToggle(event, scope)') &&
  has(api, 'return await handleSubscribeDelete(event, scope)'))

// ══════════ C. 云端：反例守卫 ══════════
console.log('\n-- C. 云端：反例守卫')
assert('C1 api 侧不得调用 webhook 专有的 _log()', !/_log\s*\(/.test(apiCode))
// 🚨 2026-09-28 推送侧实装后本条**契约升级**：不再是「不许出现 lastPushAt」（已过时），
//    而是「推送状态字段只允许推送侧写」—— 维护类 handler 一旦写它，就会制造「假成功」。
assert('C2 维护接口不得触碰推送状态字段（只允许推送侧写）', (() => {
  const maint = ['_subAdd', 'handleSubscribeToggle', 'handleSubscribeDelete',
    'handleSubscribeBotToggleAll', 'handleSubscribeBotDelete', 'handleSubscribeList']
  const bad = maint.filter(fn => {
    const body = extractMethod(api, fn)
    return !body || /lastPushAt|lastPushedItemId|lastFeedError|lastBaselineAt/.test(body)
  })
  if (bad.length) console.log('      ↳ 越界写入：' + bad.join(', '))
  return bad.length === 0
})())
assert('C3 注释指向已实装的推送侧（不再有「尚未实现」的过时说明）',
  has(api, '推送侧') && has(api, 'subscribe/push_scan') && !has(api, '尚未实现'))
assert('C4 订阅源字段对齐前端 wxml（targetName/targetId/enabled）', has(api, 'targetName:') && has(api, 'targetId:') && has(api, 'enabled: x.enabled !== false'))

// ══════════ D. 云端：按 UID 自动获取昵称（本轮新增）══════════
console.log('\n-- D. 云端：自动获取昵称（B站可用 / 微博如实降级）')
assert('D1 _biliUserInfo 已定义', has(api, 'async function _biliUserInfo(mid, opts)'))
assert('D2 用 x/web-interface/card（唯一免签名免登录口）', has(api, 'https://api.bilibili.com/x/web-interface/card?mid='))
assert('D3 card URL 逐字（含 &photo=false）', has(api, "'&photo=false'"))
assert('D4 未取到 cookie 也照样请求（不因 cookie 缺失直接失败）', has(api, 'headers: ck ? { Cookie: ck } : {}'))
assert('D5 风控时换 cookie 重试一次', has(api, 'const ck2 = await _biliCookie(true)'))
assert('D6 支持 retry:false 关闭重试（给 add 主流程保预算）', has(api, 'o.retry !== false'))
assert('D7 头像 http:// 升级为 https://（否则 <image> 静默不显示）', has(api, "face.indexOf('http://') === 0"))
assert('D8 resolve 对 B站 非数字 UID 返回 400', has(api, "'B站 UID 应为纯数字（主页 space.bilibili.com/<数字>）', 400"))
assert('D9 resolve 微博如实返回 resolved:false', has(api, 'resolved: false') && has(api, '微博接口需登录态'))
assert('D10 微博分支不得伪造昵称（name 恒为空 + 带 reason）', has(api, "type, uid, resolved: false, name: '', face: '', numeric,") && has(api, 'reason:'))

const subAddSrc = extractMethod(api, '_subAdd')
assert('D11 _subAdd 内联自动补名（retry:false + 4s）', has(subAddSrc, '_biliUserInfo(uid, { retry: false, timeoutMs: 4000 })'))
assert('D12 补名失败不阻塞添加（try/catch + console.warn）', has(subAddSrc, 'catch (e)') && has(subAddSrc, '自动获取昵称失败') && has(subAddSrc, 'console.warn'))
// 平台三态（2026-10-06 起微博下线、公众号加入）：占位名从两分支变三分支
assert('D13 补名失败回退到占位名（UP主 / 公众号 / 博主）',
  has(subAddSrc, "(type === 'bilibili' ? 'UP主' : (type === 'wechatMp' ? '公众号' : '博主')) + uid"))
assert('D14 _subAdd 校验 B站 UID 为纯数字', has(subAddSrc, "if (type === 'bilibili' && !/^\\d+$/.test(uid))"))
// 断言挂在 _subAdd 上（不是全文件）：nameAuto 既要落库，也要在 add 的返回里透出给前端显示「自动识别」
assert('D15 nameAuto 落库并在 add 返回里透出',
  has(subAddSrc, 'nameAuto,') && has(subAddSrc, 'item: _subDeco(back.data), nameAuto'))
assert('D16 返回文案区分「自动识别」', has(api, "'已添加（自动识别：' + back.data.name + '）'"))

// ══════════ E / F. 前端 add 页：已移除 ══════════
// 🚫 2026-10-08：`pages/subscribe/add` 完整表单页已整体移除 —— 它的能力（B站 / 公众号
//    填 UID、识别昵称、选群或子频道）已被订阅中心页的「⚡ 快捷订阅」面板完全覆盖，
//    两套 UI 做同一件事只会让用户二选一。故原 E 组（群信息 / 平台感知 / 真跑校验）与
//    F 组（wxml / wxss 绑定）断言一并退休；等价契约改由 I 组针对快捷订阅面板继续锁
//    （I11 payload 三要素 + 群兜底、I13 走 subscribe/resolve 等）。页面源码备份见
//    `_removed_backups/subscribe-add-20261008/`（不在 miniprogram 内，不参与打包）。
console.log('\n-- E/F. 前端 add 页：已移除（断言退休，改为反例守卫）')
assert('E0 🚫 add 页已从仓库移除，且不再被注册 / 引用（防「优化」回来）', (() => {
  const gone = !fs.existsSync(P('miniprogram', 'pages', 'subscribe', 'add', 'index.js'))
  const appJson = read(P('miniprogram', 'app.json'))
  return gone &&
    !/subscribe\/add\/index/.test(appJson) &&
    !/_withGroup\(['"]\/pages\/subscribe\/add\//.test(listJs) &&
    !/navigateToAdd/.test(listJs)
})())

// 2026-10-08：原「F. 前端 add 页：wxml / wxss 绑定」断言组（F1–F13）已随 add 页移除，
//   由上方 E0 反例守卫替代；等价契约见 I 组（快捷订阅面板的 wxml / wxss 绑定）。

// ══════════ G. 前端 list 页 ══════════
console.log('\n-- G. 前端 list 页：同类问题一并修')
assert('G1 不再依赖 globalData.currentGroupId 取值', !has(listJs, 'const groupId = app.globalData.currentGroupId'))
assert('G2 有 loadGroups + onGroupChange', has(listJs, 'async loadGroups()') && has(listJs, 'onGroupChange(e)'))
// 目标升级为「群 或 子频道」后，list 按 pushTargetType + pushTargetId 查（不再只认 groupId）
assert('G3 loadSubscribes 用所选目标（群或子频道）',
  /API\.subscribe\.list\(\{ pushTargetType: tg\.type, pushTargetId: tg\.id \}\)/.test(listJs))
assert('G4 未选群时不再弹「请先选择群」', !has(listJs, "wx.showToast({ title: '请先选择群'"))
// 断「跳转 add 页必须带上当前群」，不锁拼接形式：
//   原先是字面量 `/pages/subscribe/add/index?groupId=`，重构后由 `_withGroup()` 统一拼（顺带给其它入口复用）
//   ⇒ 两路都接受，但**必须真的带上 groupId**（拼了 URL 却不带 groupId 的假跳转不算过）
// 带目标的跳转统一由 _withGroup(base) 拼（顺带给其它入口复用）⇒ 断它真的拼上了目标参数，
//   而不是只拼了个 URL（拼了 URL 却不带目标的「假跳转」不算过）。
// G5 重构后：add 页已移除，「+ 添加」按钮不再跳转 add（防「优化」回来把半残入口加回）；
//   带目标的跳转统一由 _withGroup(base) 拼（wechat / keyword 两个入口复用），
//   断它真的拼上了目标参数，而不是只拼了个 URL（拼了 URL 却不带目标的「假跳转」不算过）。
assert('G5 不再跳转 add 页；_withGroup 用于 wechat/keyword 入口且真的带目标', (() => {
  const wg = extractMethod(listJs, '_withGroup')
  return !/_withGroup\(['"]\/pages\/subscribe\/add\/index['"]\)/.test(listJs) &&
    !!wg && /_curTarget\(\)/.test(wg) && /[?&](groupId|targetId)=/.test(wg) &&
    /_withGroup\(['"]\/pages\/subscribe\/wechat\/index\/index['"]\)/.test(listJs) &&
    /_withGroup\(['"]\/pages\/subscribe\/keyword\/index\/index['"]\)/.test(listJs)
})())
assert('G6 解析 list 返回（res.data.list）', has(listJs, 'res.data.list'))
// 群选择器 → 统一的**目标选择器**：先选类型（群/频道），再选具体目标
// 2026-10-20 更正：G7 原断言找 '📢 子频道'，但 2026-10-10 目标选择器两级联动重构后，
//   频道目标的标签是 '📢 频道'（一级：Guild）+ '↳ 子频道'（二级：SubChannel）——
//   '📢 子频道' 这个连写字符串已不存在 ⇒ 断言恒假红（与 G9 同源的重构遗留，无人复跑暴露）。
//   改为按现行两级结构断言：类型切换 + 群标签 + 频道一级标签 + 子频道二级标签 + 两个 bindchange。
assert('G7 wxml 有目标选择器（群 / 频道二态，两级联动）',
  has(listWxml, '👥 目标群') && has(listWxml, '📢 频道') && has(listWxml, '↳ 子频道') &&
  has(listWxml, 'bindchange="onTargetTypeChange"') && has(listWxml, 'bindchange="onSubTargetChange"'))
assert('G8 wxml 引用的新类在 wxss 有定义', ['group-picker', 'gp-label', 'gp-value', 'gp-err'].every((c) => has(listWxml, c) && has(listWxss, '.' + c)))
assert('G9 空态文案随目标选择变化（指向「快捷订阅」入口，不再指向自绘键盘）',
  // 2026-10-10 更正：本页目标选择器只提供**群 / 频道**（data.targetTypeOpts 无 c2c）——
  //   「私聊」是**关键词订阅**与**定时推送**的目标类型，动态订阅（B站/公众号）不支持，
  //   故空态文案不该把「私聊」算进来（原断言把三类口径误套到本页，恒假红）。
  // 断言意图不变：空态必须**随目标有无**切换，且有目标时指向「快捷订阅」这个入口。
  has(listWxml, "hasSubTarget ? '用上方「快捷订阅」订阅第一个 UP主 / 博主' : '请先在上方选择推送目标（群 / 频道）'"))

// ══════════ H. 前端 api / 演示模式契约 ══════════
console.log('\n-- H. api 封装与演示模式契约')
assert('H1 utils/api 暴露 subscribe.resolve', has(apiJs, "resolve: (p) => req.call('subscribe/resolve', p)"))
assert('H2 mock 支持 subscribe/resolve', has(mockJs, "case 'subscribe/resolve':"))
assert('H3 mock 有 subscribes 内存态', has(mockJs, 'subscribes: [],'))
assert('H4 mock 微博如实 resolved:false（不假装能取）', has(mockJs, 'resolved: false, name: \'\', face: \'\''))
assert('H5 mock add 缺群 -> fail（与云端同契约）', has(mockJs, "if (!groupId) return fail('请先选择群', 400)"))
assert('H6 mock 支持 subscribe/list|toggle|delete', ['subscribe/list', 'subscribe/toggle', 'subscribe/delete'].every((k) => has(mockJs, "case '" + k + "'")))

// ══════════ I. 前端 list 页：⚡ 快捷订阅（UID 走原生 input）══════════
// 方案变更（2026-09-28，用户明确要求「这里不需要数字按钮」）：
//   上一版在页面里自绘了 3 列数字键盘（kb-grid / kbDigits / onQuickKey），
//   视觉噪音大且与系统键盘功能重复。现改回**原生 <input type="number">** ——
//   点一下就弹系统数字键盘，更顺手，也不会有半屏自绘键盘挤占版面。
//   ⚠️ 本组断言因此从「键盘存在」翻转为「自绘键盘彻底移除」：
//      这不是删断言，而是把**被否掉的方案**钉成反例，防止下次有人「优化」回来。
console.log('\n-- I. 前端 list 页：⚡ 快捷订阅（UID 原生输入）')
{
  // I1 自绘数字键盘必须彻底移除（数据源 / 模板 / 样式 / 处理器，漏一处就会半复活）
  assert('I1 数字键盘数据源 kbDigits 已移除', !has(listJs, 'kbDigits'))
  assert('I1b wxml 与 wxss 里都不再有键盘栅格（kb-grid / kb-key / kb-display）',
    !/kb-grid|kb-key|kb-display/.test(listWxml) && !/kb-grid|kb-key|kb-display/.test(listWxss))
  assert('I1c 键盘处理器 onQuickKey / onQuickDigit 已移除',
    !extractMethod(listJs, 'onQuickKey') && !extractMethod(listJs, 'onQuickDigit'))
  assert('I1d 代码（剥离注释后）不得残留「数字键盘」的交互文案', !/数字键盘/.test(stripLineComments(listJs)))

  // I2 UID 走原生可聚焦 input（点一下弹系统数字键盘）
  // 🚨 按**绑定的 handler** 匹配，不要按 class：`.kb-uid-input` 已被公众号的搜号框复用，
  //    `match(...)[0]` 会取到公众号那个 ⇒ I2/I2b 集体假红（守卫陷阱第⑩条）。
  const uidInput = (listWxml.match(/<input[^>]*bindinput="onQuickUidInput"[^>]*>/g) || [''])[0]
  assert('I2 UID 是原生 <input> 且绑定 onQuickUidInput',
    !!uidInput && /bindinput="onQuickUidInput"/.test(uidInput))
  assert('I2b UID input 用 type="number"（UID 纯数字，弹数字键盘）', /type="number"/.test(uidInput))
  assert('I2c UID input 声明 maxlength（与 UID_MAX 同口径）', /maxlength="\d+"/.test(uidInput))
  // I2d 输入位计数必须**按区块**统计 —— 页面自 2026-09-29 起有两块独立功能
  //     （⚡ 快捷订阅 / ⏰ 定时内容推送），全页计数会把新块的输入框算进来，
  //     得出「快捷订阅区冗余」的假结论（典型「守卫滞后于实现」）。
  const _section = (wxml, startMark, endMark) => {
    const i = wxml.indexOf(startMark)
    if (i < 0) return ''
    const j = wxml.indexOf(endMark, i + startMark.length)
    return wxml.slice(i, j < 0 ? wxml.length : j)
  }
  const kbSection = _section(listWxml, '<view class="kb-card">', '<!-- 订阅类型切换 -->')
  // 2026-10-10：快捷订阅面板已收敛为**单一 B站**平台（公众号表单下线、微博入口下线），
  //   不再有「两平台分支互斥」⇒ 真契约：面板内「标识位 1（onQuickUidInput）+ 名称位 1（onQuickNameInput）」、
  //   **且无任何 onMp* handler**（公众号表单已迁出到 wechat 流程页，见 wechatmp E2b）。
  const kbS = stripHtmlComments(kbSection)
  const g = (s, re) => (s.match(re) || []).length
  const MP_FORM_H = /onMpUidInput|onMpNameInput|onMpKeywordInput|doMpSearch|pickMpResult|onMpDigestToggle|onMpDigestHour|onMpTplChange/
  assert('I2d 快捷订阅面板（单一 B站）：标识位 1 + 名称位 1，且无公众号 handler',
    g(kbS, /bindinput="onQuickUidInput"/g) === 1 &&
    g(kbS, /bindinput="onQuickNameInput"/g) === 1 &&
    g(kbS, MP_FORM_H) === 0 &&
    !/quickType === 'wechatMp'/.test(kbS),
    'B站 标识' + g(kbS, /bindinput="onQuickUidInput"/g) + '/名称' + g(kbS, /bindinput="onQuickNameInput"/g) +
    ' 残留公众号handler' + g(kbS, MP_FORM_H))
  // I2e 定时内容推送**子页**：输入位必须保持**有界**（当前 8 个：关键词 / 私聊 openid / 歌名 / 歌手 ×2 / 聚合源 / 图片-音视频 共用位 / 附言）
  //     2026-10-10 该区块已从本页抽到 pages/subscribe/push/index ⇒ 断言改读子页 wxml（在 index 页数到 0 是正常的）
  const pushSection = _section(pushWxml, '<view class="push-card">', '<!-- 已创建的定时推送 -->')
  const pushInputs = (stripHtmlComments(pushSection).match(/<input\b/g) || []).length
  assert('I2e 定时推送区输入位有界（≤8，防止配置面板无限膨胀）', !!pushSection && pushInputs <= 8, '实际 ' + pushInputs + ' 个')

  // I3 名称输入框仍受 quickNeedName 门控（平时不出现，不打扰）
  assert('I3 名称输入框有 quickNeedName 门控（平时不出现，不打扰）', has(listWxml, 'wx:if="{{quickNeedName}}"'))
  assert('I4 名称框绑定 onQuickNameInput', has(listWxml, 'bindinput="onQuickNameInput"'))

  // I5 平台切换（2026-10-06：微博因登录墙从本入口下线，第二平台换成公众号 ⇒ 断言跟着换，不是放宽）
  assert('I5 快捷订阅面板唯余 B站 一个平台（公众号/微博入口已迁/下线，不再有 data-type 切换）',
    has(listWxml, '📺 B站') &&
    !has(listWxml, 'data-type="wechatMp"') &&
    !has(listWxml, 'data-type="weibo"') &&
    !has(listWxml, "quickType === 'wechatMp'"))
  assert('I6 平台提示存在且覆盖 B站 自动识别昵称',
    /B站可自动识别昵称/.test(listWxml))
  // ⚠️ 2026-10-10：公众号能力边界告知已从订阅中心搬到 wechat 流程页（见 wechatmp E11），
  //   订阅中心不再内嵌 kb-warn 警告块（其 wxss 类也已删除）。改为反例守卫：
  //   这里再出现 kb-warn / wechatMp 提示 = 半残入口被「优化」回来。
  assert('I6b 🚫 订阅中心不再内嵌 kb-warn 公众号边界警告（边界告知已迁到 wechat 流程页）',
    !has(listWxml, 'kb-warn') && !has(listWxml, "quickType === 'wechatMp'") &&
    !has(listWxss, '.kb-warn') && !has(listWxss, '.kb-warn-t') && !has(listWxss, '.kb-warn-d'))
  // 🚫 2026-10-08：add 页已移除，原 I6c/I6d（校验 add 页与快捷订阅面板「同一能力边界」）
  //   随之失效 —— 现在只有快捷订阅面板一个入口，无需再比对。改为反例守卫：
  //   add 页源码与引用必须彻底消失（防「优化」回来把半残的微博入口又加回去）。
  assert('I6c/I6d 🚫 add 页已移除，订阅中心源码不再引用其路径', (() => {
    const gone = !fs.existsSync(P('miniprogram', 'pages', 'subscribe', 'add', 'index.js'))
    return gone &&
      !/pages\/subscribe\/add\/index/.test(listJs) &&
      !/pages\/subscribe\/add\/index/.test(listWxml)
  })())

  // I7 方法齐全（键盘类方法已移除，输入类方法必须在）
  const KB_METHODS = ['toggleKeypad', 'onQuickUidInput', 'onQuickClear', 'onQuickPaste',
    'onQuickNameInput', 'onQuickResolve', 'submitQuickSubscribe', '_applyQuickUid',
    '_quickUidErr', '_extractFromText', '_quickFirstMissing', '_resetQuick']
  const missingM = KB_METHODS.filter((m) => !extractMethod(listJs, m))
  assert('I7 输入相关方法（含私有校验）全部已定义', missingM.length === 0, missingM.join(','))

  // I8 位数上下限以模块常量声明 —— 守卫按**源码真值**注入作用域，绝不写死数字
  const UID_MIN_N = Number((listJs.match(/const UID_MIN = (\d+)/) || [])[1] || 0)
  const UID_MAX_N = Number((listJs.match(/const UID_MAX = (\d+)/) || [])[1] || 0)
  assert('I8 UID_MIN / UID_MAX 以模块常量声明', UID_MIN_N >= 3 && UID_MAX_N >= UID_MIN_N,
    'UID_MIN=' + UID_MIN_N + ' UID_MAX=' + UID_MAX_N)

  // I9 剪贴板提取 + 顺手识别
  assert('I9 用 wx.getClipboardData 读剪贴板', has(listJs, 'wx.getClipboardData({'))
  // 不锁分号：只断「粘贴命中 B站 ⇒ 自动调一次 resolve」，省掉用户再点一次按钮
  assert('I10 粘贴后 B站顺手自动识别昵称（少点一次）',
    /if \(type === 'bilibili'\) this\.onQuickResolve\(\)/.test(listJs))

  // I11 契约与 add 页完全一致：目标三要素 + 群兜底字段 + 平台 + uid
  const subSrc = extractMethod(listJs, 'submitQuickSubscribe')
  assert('I11 快捷订阅 payload 目标三要素 + 群兜底 + 平台 + uid',
    has(subSrc, 'pushTargetType: tg.type,') && has(subSrc, 'pushTargetId: tg.id,') &&
    has(subSrc, 'pushTargetLabel: tg.label || \'\',') &&
    /groupId: tg\.type === 'group' \? tg\.id : '',/.test(subSrc) &&
    /groupName: tg\.type === 'group' \? \(tg\.label \|\| ''\) : '',/.test(subSrc) &&
    has(subSrc, 'uid: uid,') && has(subSrc, 'type: type,'))
  assert('I12 走与 add 页同一组接口（add_bili/add_weibo）',
    has(subSrc, 'API.subscribe.addBili(payload)') && has(subSrc, 'API.subscribe.addWeibo(payload)'))
  assert('I13 识别走 subscribe/resolve（不自己拼昵称）', has(listJs, 'API.subscribe.resolve({ type, uid })'))
  assert('I14 防重复提交（只锁 quickBusy）', has(subSrc, 'if (this.data.quickBusy) return'))

  // I15 hover 反馈类必须在 wxss 有定义（小程序不会报错，只会静默无反馈）
  const HOVER = ['kb-head-on', 'kb-tap', 'kb-submit-on']
  const missH = HOVER.filter((c) => !has(listWxss, '.' + c))
  assert('I15 hover-class 引用的类在 wxss 均有定义', missH.length === 0, missH.join(','))

  // I16 wxml 引用到的 kb-* 类都在 wxss 有定义（漏定义 = 静默无样式）
  const kbCls = Array.from(new Set((listWxml.match(/kb-[a-z-]+/g) || [])))
  const missC = kbCls.filter((c) => !has(listWxss, '.' + c))
  assert('I16 wxml 引用的 kb-* 类在 wxss 均有定义（' + kbCls.length + ' 个）', missC.length === 0, missC.join(','))

  // I17 两个输入框都遵循「输入框内容区」铁律：显式 height + 等高 line-height
  //     （竖向 padding 归 0 由 verify-input-box.js 逐元素核验，这里只盯等高）
  const hOf = (b) => (b.match(/height:\s*(\d+)rpx/) || [])[1]
  const lhOf = (b) => (b.match(/line-height:\s*(\d+)rpx/) || [])[1]
  const uidBlk = (listWxss.match(/\.kb-uid-input\s*\{[^}]*\}/) || [''])[0]
  const nameBlk = (listWxss.match(/\.kb-name-input\s*\{[^}]*\}/) || [''])[0]
  assert('I17 .kb-uid-input 显式 height 与 line-height 等高',
    !!hOf(uidBlk) && hOf(uidBlk) === lhOf(uidBlk), 'h=' + hOf(uidBlk) + ' lh=' + lhOf(uidBlk))
  assert('I18 .kb-name-input 显式 height 与 line-height 等高',
    !!hOf(nameBlk) && hOf(nameBlk) === lhOf(nameBlk), 'h=' + hOf(nameBlk) + ' lh=' + lhOf(nameBlk))

  // ══ 真跑：从链接/文本里提取 UID ══
  const extractUid = makeFn(listJs, '_extractFromText')
  assert('I19 _extractFromText 可提取并真跑', typeof extractUid === 'function')
  if (typeof extractUid === 'function') {
    assert('I19a B站主页链接 -> bilibili + mid',
      JSON.stringify(extractUid('https://space.bilibili.com/1131457022?spm_id_from=333')) ===
      JSON.stringify({ type: 'bilibili', uid: '1131457022' }))
    assert('I19b 微博主页链接 -> weibo + uid',
      JSON.stringify(extractUid('https://weibo.com/u/2803301701')) ===
      JSON.stringify({ type: 'weibo', uid: '2803301701' }))
    assert('I19c 带空白的纯数字 -> type 为空（沿用当前平台）',
      JSON.stringify(extractUid('  1131457022\n')) === JSON.stringify({ type: '', uid: '1131457022' }))
    assert('I19d 无关文本 -> null（不乱猜）', extractUid('今天天气不错') === null)
    assert('I19e 空值 -> null', extractUid('') === null)
  }

  const quickErr = makeFn(listJs, '_quickUidErr')
  assert('I20 _quickUidErr 可提取并真跑', typeof quickErr === 'function')
  if (typeof quickErr === 'function') {
    assert('I20a 空值不报错（打字过程中不炸红）', quickErr('') === '')
    assert('I20b 正常 10 位 -> 通过', quickErr('1131457022') === '')
    assert('I20c 超 11 位 -> 提示核对', /核对/.test(quickErr('123456789012') || ''))
  }

  const quickMissing = makeFn(listJs, '_quickFirstMissing', { UID_MIN: UID_MIN_N, UID_MAX: UID_MAX_N })
  assert('I21 _quickFirstMissing 可提取并真跑（注入 UID_MIN/UID_MAX）', typeof quickMissing === 'function')
  if (typeof quickMissing === 'function') {
    // 签名已改为 (g, type, uid)：groups 走 this.data，不再从 data 里取 groups 之外的入参
    const run = (d, g, type, uid) => quickMissing.call({ _quickUidErr: quickErr, data: d }, g, type, uid)
    const G = [{ id: 'gopen_1', name: '测试群' }]
    assert('I21a 无群 -> 指向「群工具」', /群工具/.test(run({ groups: [] }, null, 'bilibili', '1131457022')))
    assert('I21b 未选群 -> 提示选择目标群', /目标群/.test(run({ groups: G }, null, 'bilibili', '1131457022')))
    assert('I21c 缺 UID -> 提示输入 UID（不再指向自绘键盘）',
      /请输入/.test(run({ groups: G }, G[0], 'bilibili', '')))
    assert('I21d 位数不足 -> 提示继续输入', /位数不足/.test(run({ groups: G }, G[0], 'bilibili', '113')))
    assert('I21e 微博缺名称 -> 提示填写', /微博/.test(run({ groups: G, quickName: '' }, G[0], 'weibo', '2803301701')))
    assert('I21f 微博有名 -> 放行', run({ groups: G, quickName: '人民日报' }, G[0], 'weibo', '2803301701') === '')
    assert('I21g B站缺名 -> 放行（服务端会兜底识别）', run({ groups: G, quickName: '' }, G[0], 'bilibili', '1131457022') === '')
  }

  // ══ 反例守卫：防止人肉打字 / 假提示 / 静默吞异常 ══
  const listCode = stripLineComments(listJs)
  assert('I22 api 侧惯例：前端不得调用 webhook 专有的 _log()', !/_log\s*\(/.test(listCode))
  assert('I23 不得静默吞异常（禁止空 catch {}）', !/catch\s*\([^)]*\)\s*\{\s*\}/.test(listCode))
  assert('I24 面板默认展开（可发现；收起态由 kbOpen 控制）',
    has(listJs, 'kbOpen: true,') && has(listWxml, 'bindtap="toggleKeypad"'))
  // 不锁分号（本文件按项目惯例统一为无分号风格），只断「这两件事真的做了」
  assert('I25 订阅成功后重置输入并刷新列表（避免同一 UID 二次提交）',
    /this\._resetQuick\(\)/.test(subSrc) && /this\.loadSubscribes\(\)/.test(subSrc))
  // 断「云端 message 优先于兜底文案」这个语义，不锁 showToast 的调用形式（重构后走 _resText 统一取文案）
  assert('I26 云端返回的明确文案原样透出（如「该群已订阅过…」不吞成「订阅失败」）',
    /wx\.showToast\(\{ title: \(r && r\.message\) \|\| '订阅失败，请检查 ID'/.test(subSrc) ||
    /_resText\(r, '订阅失败，请检查 ID'\)/.test(subSrc))
}

console.log('\n===============================================')
if (fail === 0) {
  console.log('[PASS] 全部通过：' + pass + ' 条断言')
  process.exit(0)
} else {
  console.log('[FAIL] 失败 ' + fail + ' 条 / 共 ' + (pass + fail) + ' 条')
  fails.forEach((f) => console.log('   - ' + f))
  process.exit(1)
}
