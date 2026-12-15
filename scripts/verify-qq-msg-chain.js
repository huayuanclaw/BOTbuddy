/**
 * 守卫：QQ 官方 v2「消息能力」升级（2026-11-02）
 * ─────────────────────────────────────────────────────────────────────────────
 * 依据三份官方文档：
 *   ① POST /v2/users/{user_openid}/messages      —— 单聊：msg_type 0/2/6/7/8 + is_wakeup + message_reference
 *   ② POST /v2/groups/{group_openid}/messages    —— 群聊：msg_type 0/2/7/8（**没有 6**）
 *   ③ server-inter/message/trans/text-chain      —— 文本交互：<qqbot-at-user> / <qqbot-at-everyone>
 *                                                  / <qqbot-cmd-enter> / <qqbot-cmd-input>
 *
 * 本守卫锁死四件事：
 *   A 纯函数层（miniprogram/utils/qq-msg.js）：**vm 真跑**，不靠正则猜行为。
 *     · 标签生成的转义口径：cmd 的 text/show 必须 urlencode；openid **绝不能**编码
 *       （member_openid 含 `+ / =`，编码后平台匹配不到人 ⇒ 静默 @ 不上）。
 *     · 场景支持矩阵：群聊发 msg_type=6、群聊用指令标签、群里用文本消息 @某人，
 *       这三条都是文档明文禁止的，必须在**发请求前**就拦下来（本项目额度长期贴顶，
 *       一次注定失败的云函数调用纯属浪费）。
 *     · 图文卡片字段硬约束：title 1~50、description 1~200、url / pic_url 必须 https。
 *     · 错误码字典：把 40034105 / 40054005 这类码翻成「一句话 + 下一步」。
 *   B 后端发送封装（qq_api.js）：`card` 必须映射成 msg_type=8，且**两份实现都要有**
 *     （模块级 + createClient 工厂；历史上就是漏一份 → is not a function）。
 *   C 后端 handler：卡片模式下每个群只发**一条**消息（不许再补一条文字/富媒体）。
 *     这是本次升级最实在的收益：群维度 1000 条/天、60 条/分钟，双发就是双倍消耗。
 *   D 前端接线：页面必须先本地校验再发；卡片模式必须把 imageUrl 清空。
 *
 * 运行：node scripts/verify-qq-msg-chain.js    （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')
const F_QQMSG = path.join(MP, 'utils', 'qq-msg.js')
const F_QQAPI = path.join(ROOT, 'cloudfunctions', 'qq-bot-api', 'qq_api.js')
const F_INDEX = path.join(ROOT, 'cloudfunctions', 'qq-bot-api', 'index.js')
const F_BCAST_JS = path.join(MP, 'pages', 'broadcast', 'index', 'index.js')
const F_BCAST_XML = path.join(MP, 'pages', 'broadcast', 'index', 'index.wxml')
const F_C2C_JS = path.join(MP, 'pages', 'c2c', 'c2c.js')
const F_C2C_XML = path.join(MP, 'pages', 'c2c', 'c2c.wxml')

let pass = 0, fail = 0
function check(label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}
function section(t) { console.log('\n' + t) }

function read(p, min) {
  const s = fs.readFileSync(p, 'utf8')
  if (!s.trim()) throw new Error('空文件：' + p)
  if (min && s.length < min) throw new Error('文件过短，疑似被截断：' + p + '（' + s.length + '）')
  return s
}

// ── 剔注释：逐行状态机 ──
// 🚨 不能用正则一把梭：源码注释里就写着「旧写法长什么样」当警示，
//    一条未配对的 `/*` 会把后面要检查的代码整段吞掉 ⇒ 负向锁恒真（假绿）。
function stripComments(src) {
  let out = '', i = 0, inBlock = false, inLine = false, quote = null
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (inBlock) {
      if (c === '*' && n === '/') { inBlock = false; i += 2; continue }
      if (c === '\n') out += '\n'
      i++; continue
    }
    if (inLine) {
      if (c === '\n') { inLine = false; out += '\n' }
      i++; continue
    }
    if (quote) {
      out += c
      if (c === '\\') { out += (n || ''); i += 2; continue }
      if (c === quote) quote = null
      i++; continue
    }
    if (c === '/' && n === '/') { inLine = true; i += 2; continue }
    if (c === '/' && n === '*') { inBlock = true; i += 2; continue }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; i++; continue }
    out += c; i++
  }
  return out
}

/**
 * 切片函数体。规矩（踩过两次才定下来）：
 *   ① 从「函数体开括号」起算 —— 签名带默认对象时，参数里的 `}` 会立刻把 depth 归零；
 *   ② 先跨参数表再取 `{` —— header 自身以 `{` 结尾时，按「header 后第一个 {」永远找不到；
 *   ③ **必须同时认两种定义形态**：`function foo(` 与 Page 对象的 `foo(x) {`。
 *      只认前者的话，`sendBroadcast` / `sendMsg` / `_recalc` 全部切出 0 字符，
 *      下游断言全在空串上跑 —— 那不是「全绿」，是「全假」。
 *   ④ 区分「定义」与「调用」：前置字符是 `.` 的一律当调用跳过（this.x() / client.sendGroupMessage()）；
 *      参数表后不是 `{` 的也当调用跳过。
 */
function extractFn(src, name) {
  const all = extractFnAll(src, name)
  return all.length ? all[0] : ''
}
function extractFnAll(src, name) {
  const re = new RegExp('(?:async\\s+)?\\b' + name + '\\s*\\(', 'g')
  const out = []
  let m
  while ((m = re.exec(src))) {
    // ① 排除调用：前一个非空白字符是 `.`
    let p = m.index - 1
    while (p >= 0 && /\s/.test(src[p])) p--
    if (src[p] === '.') continue
    // ② 跨参数表
    let i = m.index + m[0].length - 1   // 指向 '('
    let depth = 0
    for (; i < src.length; i++) {
      const c = src[i]
      if (c === '(') depth++
      else if (c === ')') { depth--; if (depth === 0) { i++; break } }
    }
    // ③ 再找函数体开括号；找不到说明这是调用
    while (i < src.length && /\s/.test(src[i])) i++
    if (src[i] !== '{') continue
    const bodyStart = i         // 从 `{` 起算
    let d = 0, inStr = null, esc = false
    for (; i < src.length; i++) {
      const c = src[i]
      if (inStr) {
        if (esc) { esc = false; continue }
        if (c === '\\') { esc = true; continue }
        if (c === inStr) inStr = null
        continue
      }
      if (c === '"' || c === "'" || c === '`') { inStr = c; continue }
      if (c === '{') d++
      else if (c === '}') { d--; if (d === 0) { out.push(src.slice(m.index, i + 1)); break } }
    }
    if (i >= src.length) out.push('')     // 未闭合也要留位，避免调用方误以为「只有一份实现」
    void bodyStart
  }
  return out
}
const cnt = (hay, needle) => hay.split(needle).length - 1

// ════════════════════════════════════════════════════════════════════
section('A 纯函数层：vm 真跑 miniprogram/utils/qq-msg.js')
// ════════════════════════════════════════════════════════════════════
const qmSrc = read(F_QQMSG, 4000)
const sandbox = {
  module: { exports: {} },
  exports: {},
  console: console,
  encodeURIComponent: encodeURIComponent,
  decodeURIComponent: decodeURIComponent,
  parseInt: parseInt, parseFloat: parseFloat, isFinite: isFinite,
  String: String, Number: Number, Object: Object, Array: Array,
  Math: Math, JSON: JSON, RegExp: RegExp, Error: Error, Date: Date
}
vm.createContext(sandbox)
vm.runInContext(qmSrc, sandbox, { filename: 'qq-msg.js' })
const qm = sandbox.module.exports

check('A0 模块导出可用（' + Object.keys(qm).length + ' 个成员）',
  qm && typeof qm.validate === 'function' && typeof qm.buildChain === 'function' &&
  typeof qm.explainError === 'function' && typeof qm.MSG_TYPE === 'object')

// ── A1~A4 标签生成与转义口径 ──
const AT = qm.atUser('ABC+123/DEF=')
check('A1 @用户生成官方标签 <qqbot-at-user id="…" />',
  AT === '<qqbot-at-user id="ABC+123/DEF=" />', '实际=' + AT)

// 🚨 这条是本守卫最在意的一条：openid 一旦被 urlencode，`+` 变 `%2B`、`=` 变 `%3D`，
//    平台按 id 匹配成员会落空 —— 消息照发，但**没人被 @ 到**，且没有任何报错可查。
check('A2 openid 不做 urlencode（+ / = / / 必须原样保留）',
  AT.indexOf('%2B') < 0 && AT.indexOf('%3D') < 0 && AT.indexOf('%2F') < 0, '实际=' + AT)

check('A3 @用户剔除会截断标签的字符（引号 / 尖括号）',
  qm.atUser('a"b<c>d') === '<qqbot-at-user id="abcd" />', '实际=' + qm.atUser('a"b<c>d'))

check('A4 @全体成员标签原样（官方写法，无属性）', qm.atEveryone() === '<qqbot-at-everyone />')

const CE = qm.cmdEnter('/签到 今天')
check('A5 回车指令的 text 必须 urlencode（官方：传值时需要 urlencode）',
  CE.indexOf('%2F%E7%AD%BE%E5%88%B0') === 0 + CE.indexOf('text="') + 6 &&
  CE.indexOf('/签到') < 0, '实际=' + CE)

const CI = qm.cmdInput('/查 #1', '查询一号', true)
check('A6 参数指令支持 show 与 reference=true（点开带引用回复）',
  CI.indexOf('show="%E6%9F%A5%E8%AF%A2%E4%B8%80%E5%8F%B7"') > 0 &&
  CI.indexOf('reference="true"') > 0, '实际=' + CI)

const chain = qm.buildChain({
  atUserIds: ['U1'], atEveryone: true,
  cmds: [{ kind: 'input', text: '/查' }],
  text: '正文'
})
check('A7 文本链顺序：@用户 → @全体 → 指令 → 正文',
  chain === '<qqbot-at-user id="U1" /> <qqbot-at-everyone /> <qqbot-cmd-input text="%2F%E6%9F%A5" show="%2F%E6%9F%A5" /> 正文',
  '实际=' + chain)

// ── A8~A11 场景支持矩阵与文本链前置条件 ──
check('A8 群聊支持矩阵不含 msg_type=6（输入中状态只属单聊）',
  qm.SUPPORT_MATRIX.group.indexOf(6) < 0 && qm.SUPPORT_MATRIX.c2c.indexOf(6) >= 0,
  'group=' + qm.SUPPORT_MATRIX.group.join(','))

const vGroup6 = qm.validate({ scene: 'group', msgType: 6, content: 'x', msgId: 'm1' })
check('A9 群聊发 msg_type=6 被本地拦下（否则平台 340069）',
  !vGroup6.ok && vGroup6.errors.some(e => e.field === 'msgType'), JSON.stringify(vGroup6.errors))

const vGroupAtText = qm.validate({ scene: 'group', msgType: 'text', content: 'hi', atUserIds: ['U1'] })
check('A10 群里用**文本**消息 @某人被拦（官方：群内 @用户 仅 Markdown 可解析）',
  !vGroupAtText.ok && vGroupAtText.errors.some(e => e.code === 40034011), JSON.stringify(vGroupAtText.errors))

const vGroupCmd = qm.validate({ scene: 'group', msgType: 'markdown', markdown: { content: 'x' }, cmds: [{ kind: 'enter', text: '/a' }] })
check('A11 群聊用指令标签被拦（官方：群聊和文字子频道不支持该能力）',
  !vGroupCmd.ok && vGroupCmd.errors.some(e => e.code === 40034106), JSON.stringify(vGroupCmd.errors))

const vGroupAtMd = qm.validate({ scene: 'group', msgType: 'markdown', markdown: { content: 'x' }, atUserIds: ['U1'] })
check('A12 群里 Markdown + @某人 放行（文档允许的组合）', vGroupAtMd.ok, JSON.stringify(vGroupAtMd.errors))

const vAtAll = qm.validate({ scene: 'group', msgType: 'text', content: 'hi', atEveryone: true })
check('A13 @全体只告警不拦，且告警必须点明「每群每天 1 次」',
  vAtAll.ok && vAtAll.warnings.some(w => /每天只能用 1 次/.test(w.message)), JSON.stringify(vAtAll.warnings))

const vC2cAt = qm.validate({ scene: 'c2c', msgType: 'text', content: 'hi', atUserIds: ['U1'] })
check('A14 单聊 @ 只给提醒、不拦发送（官方文本交互不覆盖单聊）',
  vC2cAt.ok && vC2cAt.warnings.some(w => w.code === 'C2C_CHAIN'), JSON.stringify(vC2cAt.warnings))

// ── A15~A19 图文卡片字段硬约束 ──
const okCard = { type: 'tuwen', content: { title: '标题', description: '描述', url: 'https://a.com/x', pic_url: 'https://a.com/p.jpg' } }
const vCardOk = qm.validate({ scene: 'group', msgType: 'card', card: okCard })
check('A15 合法图文卡片放行', vCardOk.ok, JSON.stringify(vCardOk.errors))

const vCardT = qm.validate({ scene: 'group', msgType: 'card', card: { type: 'tuwen', content: { title: 'x'.repeat(51), description: 'd', url: 'https://a.com', pic_url: 'https://a.com/p.jpg' } } })
check('A16 卡片标题 51 字被拦（官方上限 50）',
  !vCardT.ok && vCardT.errors.some(e => e.field === 'card.title'), JSON.stringify(vCardT.errors))

const vCardD = qm.validate({ scene: 'group', msgType: 'card', card: { type: 'tuwen', content: { title: 't', description: 'x'.repeat(201), url: 'https://a.com', pic_url: 'https://a.com/p.jpg' } } })
check('A17 卡片描述 201 字被拦（官方上限 200）',
  !vCardD.ok && vCardD.errors.some(e => e.field === 'card.description'), JSON.stringify(vCardD.errors))

const vCardHttp = qm.validate({ scene: 'group', msgType: 'card', card: { type: 'tuwen', content: { title: 't', description: 'd', url: 'http://a.com', pic_url: 'https://a.com/p.jpg' } } })
check('A18 卡片链接是 http 被拦（官方要求 https）',
  !vCardHttp.ok && vCardHttp.errors.some(e => e.field === 'card.url'), JSON.stringify(vCardHttp.errors))

const vCardCloud = qm.validate({ scene: 'c2c', msgType: 'card', card: { type: 'tuwen', content: { title: 't', description: 'd', url: 'https://a.com', pic_url: 'cloud://x/y.jpg' } } })
check('A19 cloud:// 配图被拦（平台只收 https 直链）',
  !vCardCloud.ok && vCardCloud.errors.some(e => e.field === 'card.pic_url'), JSON.stringify(vCardCloud.errors))

// ── A20~A22 类型与内容匹配（22006） ──
const vMdBoth = qm.validate({ scene: 'c2c', msgType: 'markdown', content: '正文', markdown: { content: 'md' } })
check('A20 同时给 content 与 markdown 被拦（官方：传了 markdown 后 content 必须为空）',
  !vMdBoth.ok && vMdBoth.errors.some(e => e.field === 'content'), JSON.stringify(vMdBoth.errors))

const vMdEmpty = qm.validate({ scene: 'c2c', msgType: 'markdown', markdown: { content: '   ' } })
check('A21 markdown.content 为空被拦（否则平台 40034008）',
  !vMdEmpty.ok && vMdEmpty.errors.some(e => e.field === 'markdown'), JSON.stringify(vMdEmpty.errors))

const vTextEmpty = qm.validate({ scene: 'group', msgType: 'text', content: '  ' })
check('A22 纯文本内容为空被拦（避免白发一次请求）',
  !vTextEmpty.ok && vTextEmpty.errors.length > 0, JSON.stringify(vTextEmpty.errors))

// ── A23~A25 频控 / 序号 / 错误码 ──
const vRate = qm.validate({ scene: 'group', msgType: 'text', content: 'hi', targets: 70 })
check('A23 目标 70 个群时给出频控告警（机器人维度 60 条/分钟）',
  vRate.ok && vRate.warnings.some(w => w.code === 40034100), JSON.stringify(vRate.warnings))

check('A24 msg_seq 自增避开 40054005 去重（边界 1 / 65534→65535 / 65535→1）',
  qm.nextSeq(0) === 1 && qm.nextSeq(65534) === 65535 && qm.nextSeq(65535) === 1 &&
  qm.nextSeq(7) === 8,
  [qm.nextSeq(0), qm.nextSeq(65534), qm.nextSeq(65535), qm.nextSeq(7)].join(','))

const ex1 = qm.explainError('单聊发送失败: {"code":40034105,"message":"no permission"}')
check('A25 能从云函数拼好的错误串里抠出官方码并翻成人话',
  ex1.code === 40034105 && /无权限/.test(ex1.title) && ex1.advice.length > 6, JSON.stringify(ex1))

const ex2 = qm.explainError(40054005)
check('A26 40054005（消息被去重）给出「换 msg_seq」的具体建议',
  ex2.code === 40054005 && /msg_seq/.test(ex2.advice), JSON.stringify(ex2))

const ex3 = qm.explainError('boom happened (callId:abc)')
check('A27 未知错误不吞成「未知错误」：保留原文并清掉 callId 尾巴',
  ex3.known === false && /boom happened/.test(ex3.text) && ex3.text.indexOf('callId') < 0, JSON.stringify(ex3))

check('A28 错误码字典覆盖两份 POST 文档的关键码（≥20 条）',
  Object.keys(qm.QQ_ERRORS).length >= 20, '条目=' + Object.keys(qm.QQ_ERRORS).length)

// ── A29~A31 额度口径 ──
check('A29 图文卡片只算 1 条消息（这是「省一半额度」的判据）',
  qm.estimateRequests({ msgType: 'card', hasImage: true, hasText: true }) === 1)
check('A30 旧的「图 + 文」算 2 条（对照）',
  qm.estimateRequests({ msgType: 'text', hasImage: true, hasText: true }) === 2)
check('A31 纯文本算 1 条', qm.estimateRequests({ msgType: 'text', hasText: true }) === 1)

const cc = qm.cardCounter(okCard)
check('A32 卡片字数计数器口径与官方上限一致（/50、/200）',
  cc.title === '2/50' && cc.description === '2/200' && cc.picOk === true && cc.urlOk === true, JSON.stringify(cc))

// ── A33 自证有牙齿：把矩阵改坏，A8/A9 应该立刻失效 ──
// 不这么做的话，「断言恒绿」和「代码真的对」在报告里长得一模一样。
const brokenSrc = qmSrc.replace(
  'group: [MSG_TYPE.TEXT, MSG_TYPE.MARKDOWN, MSG_TYPE.ARK, MSG_TYPE.MEDIA, MSG_TYPE.CARD]',
  'group: [MSG_TYPE.TEXT, MSG_TYPE.MARKDOWN, MSG_TYPE.ARK, MSG_TYPE.INPUT_NOTIFY, MSG_TYPE.MEDIA, MSG_TYPE.CARD]'
)
check('A33 自证：矩阵源码可被定向改写（否则 A8/A9 是假绿）',
  brokenSrc !== qmSrc, '未命中改写点')
if (brokenSrc !== qmSrc) {
  const sb2 = {
    module: { exports: {} }, exports: {}, console: console,
    encodeURIComponent: encodeURIComponent, parseInt: parseInt, isFinite: isFinite,
    String: String, Number: Number, Object: Object, Array: Array,
    Math: Math, JSON: JSON, RegExp: RegExp, Error: Error, Date: Date
  }
  vm.createContext(sb2)
  vm.runInContext(brokenSrc, sb2, { filename: 'qq-msg-broken.js' })
  const qm2 = sb2.module.exports
  const errsBroken = qm2.validate({ scene: 'group', msgType: 6, content: 'x', msgId: 'm1' }).errors
  const errsReal = qm.validate({ scene: 'group', msgType: 6, content: 'x', msgId: 'm1' }).errors
  // 判据放在「场景不支持(22006)」这一条上：INPUT_NOTIFY 自身还有一条「仅单聊可用」的错，
  // 用「整体 ok」判定会永远为 false（那种断言看起来绿、实际什么都没验证）。
  check('A34 自证：矩阵被改坏后，22006「场景不支持」不再出现（证明 A8/A9 真在起作用）',
    errsReal.some(e => e.code === 22006) && !errsBroken.some(e => e.code === 22006),
    'real=' + JSON.stringify(errsReal.map(e => e.code)) + ' broken=' + JSON.stringify(errsBroken.map(e => e.code)))
}

// ════════════════════════════════════════════════════════════════════
section('B 后端封装：card → msg_type=8，且两份实现都不能漏')
// ════════════════════════════════════════════════════════════════════
const qqApiRaw = read(F_QQAPI, 20000)
const qqApi = stripComments(qqApiRaw)
check('B0 剔注释自证：剔后 ≥ 原文 60% 且剔除 > 5000（' + qqApi.length + '/' + qqApiRaw.length + '）',
  qqApi.length / qqApiRaw.length >= 0.6 && (qqApiRaw.length - qqApi.length) > 5000)

const gFns = extractFnAll(qqApi, 'sendGroupMessage')
check('B1 sendGroupMessage 有两份实现（模块级 + createClient 工厂），实际 ' + gFns.length + ' 份',
  gFns.length === 2, '份数=' + gFns.length)

const gOk = gFns.filter(f => f.indexOf('payload.msg_type = 8') >= 0 && f.indexOf('payload.card = opts.card') >= 0)
check('B2 两份 sendGroupMessage 都支持图文卡片（漏一份 = 换个机器人就发不出卡片）',
  gOk.length === 2, '命中=' + gOk.length + '/' + gFns.length)

const gCardFirst = gFns.every(f => {
  const iCard = f.indexOf('opts.card')
  const iMd = f.indexOf('opts.markdown')
  return iCard >= 0 && iMd > iCard      // 卡片判断必须排在 markdown 之前，否则卡片被当成 md
})
check('B3 卡片分支排在 markdown 之前（顺序即优先级）', gCardFirst)

const cFns = extractFnAll(qqApi, 'sendC2CMessage')
check('B4 sendC2CMessage 有两份实现，实际 ' + cFns.length + ' 份', cFns.length === 2, '份数=' + cFns.length)

// 单聊的两份实现是把 msg_type 归一进局部变量 msgType（不是直接写 payload.msg_type），
// 所以这里必须认 `msgType = 8` 这个赋值，别拿群聊那份的写法硬套。
const cOk = cFns.filter(f => f.indexOf('opts.card') >= 0 && /msgType\s*=\s*8/.test(f))
check('B5 两份 sendC2CMessage 都支持 msg_type=8', cOk.length === 2, '命中=' + cOk.length + '/' + cFns.length)

const cWake = cFns.filter(f => f.indexOf('is_wakeup') >= 0)
check('B6 两份 sendC2CMessage 都支持 is_wakeup（互动召回，仅单聊）', cWake.length === 2, '命中=' + cWake.length)

const wakeGuarded = cFns.every(f => {
  const iElse = f.indexOf('payload.client_msg_id')
  const iWake = f.indexOf('payload.is_wakeup = true')
  return iElse >= 0 && iWake > iElse     // 只在「无 msg_id」分支里声明，与 msg_id 互斥
})
check('B7 is_wakeup 只出现在「主动消息」分支（与 msg_id / event_id 互斥）', wakeGuarded)

const dropOk = cFns.every(f => f.indexOf('const dropContent') >= 0 && /content:\s*dropContent\s*\?\s*''/.test(f))
check('B8 两份实现都在 markdown / card 形态下把 content 置空（否则 22006）', dropOk)

const gRef = gFns.filter(f => f.indexOf('payload.message_reference') >= 0)
const cRef = cFns.filter(f => f.indexOf('payload.message_reference') >= 0)
check('B9 两份群聊 + 两份单聊都支持 message_reference（引用回复）',
  gRef.length === 2 && cRef.length === 2, 'group=' + gRef.length + ' c2c=' + cRef.length)

// ════════════════════════════════════════════════════════════════════
section('C 后端 handler：卡片模式每个群只发一条')
// ════════════════════════════════════════════════════════════════════
const idxRaw = read(F_INDEX, 100000)
const idx = stripComments(idxRaw)
check('C0 剔注释自证：剔后 ≥ 原文 60% 且剔除 > 5000（' + idx.length + '/' + idxRaw.length + '）',
  idx.length / idxRaw.length >= 0.6 && (idxRaw.length - idx.length) > 5000)

const normCard = extractFn(idx, '_normalizeTuwenCard')
check('C1 _normalizeTuwenCard 存在且非空（' + normCard.length + ' 字符）', normCard.length > 500)
check('C2 卡片校验真的做 https 与长度（不是「能拼出来就发」）',
  normCard.indexOf('_isHttpsLink') >= 0 && normCard.indexOf('_CARD_LIMITS') >= 0 &&
  cnt(normCard, '_isHttpsLink(') >= 2, 'https 判定次数=' + cnt(normCard, '_isHttpsLink('))

const c2cFn = extractFn(idx, 'handleC2cSend')
check('C3 handleC2cSend 存在且非空（' + c2cFn.length + ' 字符）', c2cFn.length > 1000)
check('C4 单聊发送走卡片归一化（card 分支）',
  c2cFn.indexOf('_normalizeTuwenCard(card') >= 0 && c2cFn.indexOf('card: cardPayload') >= 0)
check('C5 单聊 markdown 包成 {content} 对象（40034124 就是把 md 当字符串塞进去）',
  /markdown:\s*\{\s*content:\s*plainContent\s*\}/.test(c2cFn), '未命中')
check('C6 单聊发送失败把平台原文带出去（否则前端无从翻成人话）',
  c2cFn.indexOf('_errStr(e') >= 0)

const bFn = extractFn(idx, 'handleBroadcastSend')
check('C7 handleBroadcastSend 存在且非空（' + bFn.length + ' 字符）', bFn.length > 1500)

const cardBranchStart = bFn.indexOf('if (cardPayload) {')
const cardBranchEnd = bFn.indexOf('} else {', cardBranchStart)
const cardBranch = (cardBranchStart >= 0 && cardBranchEnd > cardBranchStart)
  ? bFn.slice(cardBranchStart, cardBranchEnd) : ''
check('C8 卡片分支切片非空（' + cardBranch.length + ' 字符）', cardBranch.length > 30)
check('C9 卡片分支只调一次 sendGroupMessage({card})，且**不再**走 sendGroupMedia',
  cardBranch.indexOf('sendGroupMessage(openid, { card: cardPayload })') >= 0 &&
  cardBranch.indexOf('sendGroupMedia') < 0, cardBranch ? '片段=' + cardBranch.trim() : 'no span')
check('C10 卡片分支里不得再补发文字（一条消息搞定才叫省额度）',
  cnt(cardBranch, 'sendGroupMessage') === 1, '次数=' + cnt(cardBranch, 'sendGroupMessage'))

check('C11 广播回传 requests（页面要据此显示额度消耗）', bFn.indexOf('requests,') >= 0 || bFn.indexOf('requests:') >= 0)
check('C12 广播 markdown 也包 {content} 对象', /markdown:\s*\{\s*content:\s*body\s*\}/.test(bFn))
check('C13 @全体成员的标签插在正文之前（官方文本链顺序）',
  bFn.indexOf("const tagAll = '<qqbot-at-everyone />'") >= 0 && bFn.indexOf('tagAll + \' \' + text') >= 0)
check('C14 @全体按「每群每自然日 1 次」前置检查（否则第二次静默不生效）',
  bFn.indexOf('_atAllUsedGroupsToday') >= 0 && bFn.indexOf('atAllTargets') >= 0)

const atAllFn = extractFn(idx, '_atAllUsedGroupsToday')
check('C15 @全体额度查询按「今天 00:00」切自然日',
  atAllFn.length > 200 && atAllFn.indexOf('_todayStartCN()') >= 0, atAllFn ? 'len=' + atAllFn.length : 'no fn')
check('C16 @全体额度查询失败时按「没用过」放行（宁可让平台拦，也不凭空拦住用户）',
  atAllFn.length > 200 && /catch\s*\(_\)\s*\{/.test(atAllFn) && atAllFn.indexOf('return out') > 0)

// ════════════════════════════════════════════════════════════════════
section('D 前端接线：先本地校验，卡片模式不许双发')
// ════════════════════════════════════════════════════════════════════
const bJs = stripComments(read(F_BCAST_JS, 3000))
check('D1 广播台引入 qq-msg 纯函数层', bJs.indexOf("require('../../../utils/qq-msg')") >= 0)

const bSend = extractFn(bJs, 'sendBroadcast')
check('D2 sendBroadcast 切片非空（' + bSend.length + ' 字符）', bSend.length > 800)
const iValidate = bSend.indexOf('qm.validate(')
const iSend = bSend.indexOf('broadcast.send(')
check('D3 本地预校验发生在调用云函数之前（校验在后 = 该省的那次请求已经花掉了）',
  iValidate >= 0 && iSend > iValidate, 'validate=' + iValidate + ' send=' + iSend)
check('D4 校验不通过直接 return，不进入发送流程',
  /if\s*\(!v\.ok\)\s*\{[\s\S]{0,200}?return/.test(bSend))
check('D5 payload 带 msgType 与 card（后端靠这两个字段派发）',
  bSend.indexOf('msgType: d.msgType') >= 0 && bSend.indexOf('payload.card = qm.buildTuwenCard') >= 0)
check('D6 卡片模式下把 imageUrl 清空（否则卡片 + 富媒体 = 两条，省额度的目的落空）',
  /payload\.imageUrl = ''/.test(bSend))
check('D7 发送失败走 explainError 翻人话',
  bSend.indexOf('qm.explainError') >= 0)

const bRecalc = extractFn(bJs, '_recalc')
check('D8 _recalc 接收「刚 setData 还没合并」的新值（否则字数/勾选数慢一拍）',
  /_recalc\s*\(\s*ov\s*\)/.test(bRecalc) && bRecalc.indexOf('o.card != null') >= 0,
  bRecalc ? bRecalc.slice(0, 80) : 'no fn')
check('D9 _recalc 内不再读 this.data.card 当唯一来源（必须允许形参覆盖）',
  bRecalc.indexOf('o.card') >= 0)

const bXml = read(F_BCAST_XML, 2000)
check('D10 广播台 WXML 提供三种消息类型切换（文本 / Markdown / 图文卡片）',
  bXml.indexOf('onPickType') >= 0 && bXml.indexOf('data-key') >= 0)
check('D11 广播台 WXML 有卡片字段表单（标题 / 描述 / 链接）',
  bXml.indexOf('data-field="title"') >= 0 && bXml.indexOf('data-field="description"') >= 0 &&
  bXml.indexOf('data-field="url"') >= 0)
check('D12 广播台 WXML 的发送按钮会被本地硬错禁用',
  /disabled="\{\{selectedCount === 0 \|\| sending \|\| errors\.length > 0\}\}"/.test(bXml))

const cJs = stripComments(read(F_C2C_JS, 8000))
check('D13 单聊页引入 qq-msg 纯函数层', cJs.indexOf("require('../../utils/qq-msg')") >= 0)
const cSend = extractFn(cJs, 'sendMsg')
check('D14 单聊页发送前本地校验',
  cSend.indexOf('qm.validate(') >= 0 && cSend.indexOf('callAuto(') > cSend.indexOf('qm.validate('))
check('D15 单聊页支持图文卡片（MSG_TYPES 含 card 且 payload 带 card）',
  /value:\s*'card'/.test(cJs) && cSend.indexOf('payload.card = card') >= 0)
check('D16 单聊页失败按官方错误码解释', cSend.indexOf('qm.explainError') >= 0)

const cXml = read(F_C2C_XML, 2000)
// 负向锁：旧版 picker 用 `form.msgType==='markdown'?1:0` 硬编码下标，
// 加第三种类型后必然错位（选「图文卡片」显示成 Markdown）⇒ 必须改成 typeIndex。
check('D17 单聊页 picker 用 typeIndex 定位，不再硬编码 markdown?1:0',
  cXml.indexOf("=== 'markdown'?1:0") < 0 && cXml.indexOf('{{typeIndex}}') >= 0)
check('D18 单聊页 WXML 有卡片字段输入区', cXml.indexOf('data-field="title"') >= 0)

console.log('\n────────────────────────────────────────────')
console.log((fail === 0 ? '✅ 全部通过' : '❌ 失败 ' + fail + ' 项') + '：' + pass + ' 通过 / ' + (pass + fail) + ' 总计')
process.exit(fail === 0 ? 0 : 1)
