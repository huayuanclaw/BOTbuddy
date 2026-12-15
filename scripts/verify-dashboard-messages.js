// 定点断言：看板页「今日消息」弹窗（dashboard/messages）—— 回归守卫。
//
// 用法：node scripts/verify-dashboard-messages.js
//
// 为什么必须自动化（2026-09-27 实战）：
//   需求是「点卡片弹窗看今日消息」。难点不在 UI，而在**数据从哪来**：
//     · webhook 的 _incDash('todayMessages', 1) 只累加计数器，库里没有任何消息明细表；
//     · 唯一的逐条明细源是 webhook 写的一行结构化日志
//         'msg: type=... content=... text=... img=Y|N'
//       ⇒ 这是**跨函数、跨仓库的隐式契约**：webhook 改了日志格式，小程序的弹窗就会
//         静默变空，且任何一侧单测都发现不了（各自都是"对的"）。故本脚本把这条契约
//         写成显式断言。
//   另有三条实测得出的硬约束，任何一条回来都会复发：
//     · bot_logs 线上只有 _createTime(-1)/level/_openid/message 四条索引，
//       where({botAppId}) 会让 22 万行退化成全表扫描 ⇒ 必须按 _createTime 范围取回
//       后内存过滤；
//     · _log() 对 msg 做 slice(0,500)，长文本的 JSON.stringify 结果会被截断 ⇒
//       解析必须能降级、绝不抛错；
//     · 查询必须 where 与 orderBy 同字段，才能复用同一条索引。
//
// 本脚本**从真实源码提取函数体真跑**（不是复制一份来测），并对源码做防漂移断言。
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const API_IDX = path.join(ROOT, 'cloudfunctions', 'qq-bot-api', 'index.js')
const WEBHOOK = path.join(ROOT, 'cloudfunctions', 'qq-bot-webhook', 'index.js')
const MP_JS = path.join(ROOT, 'miniprogram', 'pages', 'dashboard', 'dashboard.js')
const MP_WXML = path.join(ROOT, 'miniprogram', 'pages', 'dashboard', 'dashboard.wxml')

let failures = 0
function check(cond, label) {
  if (cond) { console.log('  OK   ' + label); return true }
  console.log('  FAIL ' + label); failures++; return false
}
function read(p) { return fs.readFileSync(p, 'utf8') }

// 括号配平提取函数体：函数内有多层嵌套对象/分支，非贪婪正则会在第一个行首 } 处误截断。
function extractBlock(src, name) {
  const re = new RegExp('(?:^|\\n)((?:async\\s+)?function\\s+' + name + '\\s*\\()')
  const m = re.exec(src)
  if (!m) throw new Error('未能从源码提取 ' + name + '（改动了函数定义格式？）')
  const open = src.indexOf('{', m.index + m[1].length)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return src.slice(m.index, i + 1)
    }
  }
  throw new Error('函数 ' + name + ' 括号不闭合')
}

// 防漂移断言只针对**代码**：本模块注释里大量引用了「旧写法/为什么不能用」，
// 不剥注释会把解释性文字当成违规命中。
const stripComments = (s) => s.replace(/^[ \t]*\/\/.*$/gm, '')

// ── 假 DB：只实现 handler 用到的那几个链式方法 ──
function makeFakeDb(rows) {
  const q = {
    where() { return q },
    orderBy() { return q },
    limit() { return q },
    skip() { return q },
    get: async () => ({ data: rows })
  }
  return { collection: () => q }
}

// 线上真实日志行样本（从 bot_logs 抓取，勿改；改了就不再是真实契约）
const L_IMG = 'msg: type=GROUP_MESSAGE_CREATE content="" text="" img=Y'
const L_MULTI = 'msg: type=GROUP_MESSAGE_CREATE content="QX Bot一款使用Python搭建的QQ官方Bot框架\\n支持py+易语言双语言插件开发\\nQX助力你轻松搭建QQ机器人\\n群号：531969190" text="QX Bot一款使用Python搭建的QQ官方Bot框架\\n支持py+易语言双语言插件开发\\nQX助力你轻松搭建QQ机器人\\n群号：531969190" img=N'
const L_BIND = 'msg: type=C2C_MESSAGE_CREATE content="绑定" text="绑定" img=N'
const L_GARDEN = 'msg: type=C2C_MESSAGE_CREATE content="/我的花园" text="/我的花园" img=N'
const L_EVENT = '📥 Webhook 收到事件 t=GROUP_MESSAGE_CREATE appId=1903407887'
const L_SIG = 'Webhook 签名校验通过 appId=1903407887'
const L_AICFG = '[AI-CFG] appId=1903407887 found=0'

const TODAY = 1790481707471

async function main() {
  const apiSrc = read(API_IDX)
  const whSrc = read(WEBHOOK)
  const mpJs = read(MP_JS)
  const mpWxml = read(MP_WXML)

  // ── ① 场景归类 _msgSceneOf ──
  console.log('\n① 场景归类（_msgSceneOf）')
  {
    const body = extractBlock(apiSrc, '_msgSceneOf')
    const f = new Function(body + '\nreturn _msgSceneOf')()
    check(f('GROUP_MESSAGE_CREATE') === 'group', '群消息 GROUP_MESSAGE_CREATE → group')
    check(f('GROUP_AT_MESSAGE_CREATE') === 'group', '群 @ 消息 GROUP_AT_MESSAGE_CREATE → group')
    check(f('C2C_MESSAGE_CREATE') === 'c2c', '单聊 C2C_MESSAGE_CREATE → c2c')
    check(f('AT_MESSAGE_CREATE') === 'channel', '频道 AT_MESSAGE_CREATE → channel')
    check(f('DIRECT_MESSAGE_CREATE') === 'channel', '频道私信 DIRECT_MESSAGE_CREATE → channel')
    check(f('FRIEND_ADD') === 'other', '非消息事件 → other')
    check(f('') === 'other', '空类型 → other')
    check(f(null) === 'other', 'null → other')
  }

  // ── ② JSON 反转义 _jsonUnquote（含 500 字符截断降级）──
  console.log('\n② 消息文本还原（_jsonUnquote）')
  {
    const body = extractBlock(apiSrc, '_jsonUnquote')
    const f = new Function(body + '\nreturn _jsonUnquote')()
    check(f('"绑定"') === '绑定', '普通中文字符串')
    check(f('"a\\nb"') === 'a\nb', '\\n 还原为真实换行')
    check(f('"\\u4f60\\u597d"') === '你好', '\\uXXXX 还原为中文')
    check(f('""') === '', '空字符串')
    check(f('abc') === 'abc', '非引号开头 → 原样返回')
    check(f('') === '', '空输入 → 空输出')
    check(f(null) === '', 'null → 空输出')
    // 截断：JSON.stringify 结果被 slice(0,500) 砍掉尾部闭合引号
    const truncated = '"很长的文本' + 'x'.repeat(60)
    const got = f(truncated)
    check(got.indexOf('很长的文本') === 0 && got.indexOf('"') === -1,
      '被截断的不完整 JSON 降级为剥引号原文（不抛错、不丢整条）')
    check(f('"他说\\"你好\\""') === '他说"你好"', '转义引号还原')
  }

  // ── ③ 消息日志行解析 _parseMsgLogLine（用线上真实样本）──
  console.log('\n③ 消息行解析（_parseMsgLogLine，真实线上样本）')
  {
    const jq = extractBlock(apiSrc, '_jsonUnquote')
    const body = extractBlock(apiSrc, '_parseMsgLogLine')
    const f = new Function(jq + '\n' + body + '\nreturn _parseMsgLogLine')()

    const a = f(L_IMG)
    check(a && a.type === 'GROUP_MESSAGE_CREATE', '纯图片消息：type 正确')
    check(a && a.text === '' && a.img === true, '纯图片消息：text 空、img=true（前端显示 [图片]）')

    const b = f(L_MULTI)
    check(b && b.type === 'GROUP_MESSAGE_CREATE', '多行文本：type 正确')
    check(b && b.text.indexOf('QX Bot') === 0 && b.text.indexOf('\n') > 0,
      '多行文本：\\n 被还原为真实换行（WXML 才能正确换行显示）')
    check(b && b.text.indexOf('群号：531969190') > 0, '多行文本：完整保留到结尾（未被 img= 误截）')
    check(b && b.img === false, '多行文本：img=false')
    check(b && b.text.indexOf(' content=') === -1, 'content= 段未被混入 text')

    const c = f(L_BIND)
    check(c && c.text === '绑定' && c.type === 'C2C_MESSAGE_CREATE', '单聊中文短消息')
    const d = f(L_GARDEN)
    check(d && d.text === '/我的花园', '单聊斜杠命令文本')

    check(f(L_SIG) === null, '签名校验行 → null（不算消息）')
    check(f(L_AICFG) === null, '普通 info 日志 → null')
    check(f(L_EVENT) === null, '「收到事件」行 → null（不算消息）')
    check(f('') === null, '空行 → null')
    check(f(null) === null, 'null → null')
    // 前缀必须完整匹配，避免把「msg: type=」出现在文中的日志误当消息
    check(f('xx msg: type=C2C_MESSAGE_CREATE content="a" text="a" img=N') === null,
      '前缀非行首 → null（拒绝误命中）')
  }

  // ── ④ 事件行解析 _parseEventLogLine ──
  console.log('\n④ 事件行解析（_parseEventLogLine）')
  {
    const body = extractBlock(apiSrc, '_parseEventLogLine')
    const f = new Function(body + '\nreturn _parseEventLogLine')()
    check(f(L_EVENT) === 'GROUP_MESSAGE_CREATE', '提取事件类型')
    check(f('📥 Webhook 收到事件 t=C2C_MESSAGE_CREATE appId=1') === 'C2C_MESSAGE_CREATE', '单聊事件类型')
    check(f(L_IMG) === '', '消息行 → 空串（不误当事件行）')
    check(f('') === '', '空行 → 空串')
  }

  // ── ⑤ handler 端到端：归属隔离 / 场景分布 / 目录分页 ──
  console.log('\n⑤ dashboard/messages 端到端（假 DB 驱动真 handler）')
  {
    const helperSrc = [
      extractBlock(apiSrc, '_msgSceneOf'),
      extractBlock(apiSrc, '_jsonUnquote'),
      extractBlock(apiSrc, '_parseMsgLogLine'),
      extractBlock(apiSrc, '_parseEventLogLine'),
      extractBlock(apiSrc, '_fmtTime')
    ].join('\n')
    const handlerBody = extractBlock(apiSrc, 'handleDashboardMessages')

    const rows = [
      { botAppId: 'BOT_A', msg: L_EVENT, timestamp: TODAY, _createTime: new Date(TODAY) },
      { botAppId: 'BOT_A', msg: L_IMG, timestamp: TODAY - 1000, _createTime: new Date(TODAY - 1000) },
      { botAppId: 'BOT_A', msg: L_BIND, timestamp: TODAY - 2000, _createTime: new Date(TODAY - 2000) },
      { botAppId: 'BOT_A', msg: L_GARDEN, timestamp: TODAY - 3000, _createTime: new Date(TODAY - 3000) },
      { botAppId: 'BOT_B', msg: L_GARDEN, timestamp: TODAY - 4000, _createTime: new Date(TODAY - 4000) },
      { botAppId: '', msg: L_BIND, timestamp: TODAY - 5000, _createTime: new Date(TODAY - 5000) },
      { botAppId: 'BOT_A', msg: L_AICFG, timestamp: TODAY - 6000, _createTime: new Date(TODAY - 6000) }
    ]

    const makeHandler = (botAppId, sysAppId, data) => {
      const body = handlerBody + '\nreturn handleDashboardMessages'
      const f = new Function(
        'db', '_', 'COL_LOGS', 'withTimeout', '_resolveActiveBot', 'ok', 'fail', '_errStr', '_fmtTime', 'process',
        helperSrc + '\n' + body
      )
      return f(
        makeFakeDb(data),
        { gte: (d) => ({ $gte: d }) },
        'bot_logs',
        async (p, ms, fb) => { try { const r = await p; return r === undefined ? fb : r } catch (e) { return fb } },
        async () => ({ user: { userId: 'u1' }, bot: botAppId ? { appId: botAppId } : null }),
        (d, m) => ({ ok: true, data: d, message: m }),
        (m, c) => ({ ok: false, message: m, code: c }),
        (e) => String((e && e.message) || e),
        (ts) => {
          if (!ts) return '--'
          const d = ts instanceof Date ? ts : new Date(ts)
          if (isNaN(d.getTime())) return '--'
          const pad = n => (n < 10 ? '0' + n : n)
          return pad(d.getHours()) + ':' + pad(d.getMinutes())
        },
        { env: { QQ_APP_ID: sysAppId } }
      )
    }

    const res = await makeHandler('BOT_A', 'SYS_BOT', rows)({})
    check(res.ok === true, '正常返回 ok')
    const d1 = res.data
    check(d1.allTotal === 3, '只统计本机器人消息（过滤掉 BOT_B 与无归属）→ 3 条')
    check(d1.total === 3, '无筛选时 total=3')
    check(d1.scenes.group === 1 && d1.scenes.c2c === 2, '场景分布：群 1 / 单聊 2')
    check(d1.events.total === 1, '入站事件统计：1 起')
    check(d1.events.byType.length === 1 && d1.events.byType[0].type === 'GROUP_MESSAGE_CREATE',
      '事件分布按次数排序且含类型名')
    check(d1.list.length === 3, '列表返回 3 条')
    check(d1.list[0].timeText !== undefined && d1.list[0].key.length > 0,
      '每条带 key（wx:key 用）与 timeText（后端算好时间）')
    check(d1.list.some(x => x.text === '[图片]' && x.img === true),
      '纯图片消息：text 降级为「[图片]」且 img=true（列表不会出现空行）')
    check(d1.list.every(x => x.text !== '' && x.text !== undefined),
      '任何条目 text 都非空（空文本必被兜底替换）')
    check(new Set(d1.list.map(x => x.key)).size === 3, 'key 唯一（同秒多条不撞 key）')

    // 无归属（botAppId 缺失）日志：非系统机器人不可见（只有系统号才认领历史无标记日志）
    check(d1.list.length === 3 && d1.allTotal === 3,
      '非系统机器人：无归属（botAppId 缺失）日志对不可见（仅自身 3 条）')

    // 系统号认领行为：用干净数据集单独验证（避免与上面 BOT_A 的预期互相干扰）
    const rowsSys = [
      { botAppId: 'SYS_BOT', msg: L_BIND, timestamp: TODAY, _createTime: new Date(TODAY) },
      { botAppId: 'BOT_A', msg: L_GARDEN, timestamp: TODAY - 1000, _createTime: new Date(TODAY - 1000) },
      { botAppId: '', msg: L_IMG, timestamp: TODAY - 2000, _createTime: new Date(TODAY - 2000) }
    ]
    const resSys = await makeHandler('SYS_BOT', 'SYS_BOT', rowsSys)({})
    check(resSys.data.allTotal === 2,
      '系统机器人：自身 1 条 + 认领「无 botAppId」历史日志 1 条 = 2（他人机器人 1 条仍被隔离）')
    check(resSys.data.scenes.c2c === 1 && resSys.data.scenes.group === 1,
      '系统号场景分布：单聊 1（自身）+ 群 1（被认领的无归属图片消息）')
    const resA2 = await makeHandler('BOT_A', 'SYS_BOT', rowsSys)({})
    check(resA2.data.allTotal === 1,
      '非系统机器人：仅自身 1 条（既不认领无归属，也看不到他人机器人）')

    // 场景筛选
    const resC2c = await makeHandler('BOT_A', 'SYS_BOT', rows)({ scene: 'c2c' })
    check(resC2c.data.total === 2 && resC2c.data.list.every(x => x.scene === 'c2c'),
      'scene=c2c 只返回单聊消息')
    check(resC2c.data.scenes.group === 1, '筛选后 scenes 仍是全量分布（摘要不随筛选变化）')
    check(resC2c.data.scene === 'c2c', '回传生效的 scene 便于前端回显')

    // 非法 scene 降级为 all
    const resBad = await makeHandler('BOT_A', 'SYS_BOT', rows)({ scene: 'hack' })
    check(resBad.data.scene === 'all' && resBad.data.total === 3, '非法 scene 降级为 all')

    // 分页
    const p1 = await makeHandler('BOT_A', 'SYS_BOT', rows)({ page: 1, size: 2 })
    check(p1.data.list.length === 2 && p1.data.hasMore === true, '第 1 页 size=2 → 2 条且 hasMore')
    const p2 = await makeHandler('BOT_A', 'SYS_BOT', rows)({ page: 2, size: 2 })
    check(p2.data.list.length === 1 && p2.data.hasMore === false, '第 2 页 → 1 条且 hasMore=false')
    const p9 = await makeHandler('BOT_A', 'SYS_BOT', rows)({ page: 9, size: 2 })
    check(p9.data.list.length === 0 && p9.data.hasMore === false, '越界页 → 空列表、hasMore=false')
    {
      const s1 = new Set(p1.data.list.map(x => x.key))
      const s2 = new Set(p2.data.list.map(x => x.key))
      check(s1.size === 2 && s2.size === 1 && Array.from(s1).every(k => !s2.has(k)),
        '两页 key 完全无重叠（翻页不会重复条目）')
    }

    // 无消息但有事件的空态
    const resEmpty = await makeHandler('BOT_A', 'SYS_BOT', [
      { botAppId: 'BOT_A', msg: L_EVENT, timestamp: TODAY, _createTime: new Date(TODAY) }
    ])({})
    check(resEmpty.data.allTotal === 0 && resEmpty.data.list.length === 0, '今日无消息 → 空列表（前端走空态）')
    check(resEmpty.data.events.total === 1, '无消息但有事时仍回传事件计数（空态文案可解释「不是坏了」）')

    // DB 异常 → withTimeout 兜底为空数组，不抛错
    const badDb = {
      collection: () => ({
        where() { return this }, orderBy() { return this }, limit() { return this },
        get: async () => { throw new Error('ESOCKETTIMEDOUT') }
      })
    }
    {
      const body = handlerBody + '\nreturn handleDashboardMessages'
      const f = new Function(
        'db', '_', 'COL_LOGS', 'withTimeout', '_resolveActiveBot', 'ok', 'fail', '_errStr', '_fmtTime', 'process',
        helperSrc + '\n' + body
      )
      const r = await f(
        badDb, { gte: (d) => ({ $gte: d }) }, 'bot_logs',
        async (p, ms, fb) => { try { const v = await p; return v === undefined ? fb : v } catch (e) { return fb } },
        async () => ({ user: { userId: 'u1' }, bot: { appId: 'BOT_A' } }),
        (dd, m) => ({ ok: true, data: dd, message: m }),
        (m, c) => ({ ok: false, message: m, code: c }),
        (e) => String((e && e.message) || e),
        () => '--',
        { env: { QQ_APP_ID: 'SYS_BOT' } }
      )({})
      check(r.ok === true && r.data.list.length === 0 && r.data.truncated === false,
        'DB 超时/异常 → 降级为空列表，绝不把整页拖崩')
    }

    // 触顶标记
    const big = []
    for (let i = 0; i < 1000; i++) big.push({ botAppId: 'BOT_A', msg: L_BIND, timestamp: TODAY - i, _createTime: new Date(TODAY - i) })
    const resBig = await makeHandler('BOT_A', 'SYS_BOT', big)({})
    check(resBig.data.truncated === true, '取满 1000 上限 → truncated=true（如实上报明细可能不全）')
    check(resBig.data.allTotal === 1000, '触顶时 total 仍为该批统计值')
  }

  // ── ⑥ 跨模块契约：webhook 写入格式 ↔ api 解析格式 ──
  console.log('\n⑥ 跨模块契约（webhook 日志格式 ↔ api 解析器）')
  {
    const whCode = stripComments(whSrc)
    check(whCode.indexOf("'msg: type='") >= 0, 'webhook 仍在写 "msg: type=" 前缀（数据源契约）')
    check(whCode.indexOf("' content='") >= 0, 'webhook 仍写 " content=" 段')
    check(whCode.indexOf("' text='") >= 0, 'webhook 仍写 " text=" 段')
    check(whCode.indexOf("' img='") >= 0, 'webhook 仍写 " img=" 段（解析器的右边界锚点）')
    check(whCode.indexOf("'📥 Webhook 收到事件 t='") >= 0, 'webhook 仍写「📥 Webhook 收到事件 t=」行（事件统计契约）')
    check(whCode.indexOf("_incDash('todayMessages'") >= 0, 'webhook 仍在累加 todayMessages')

    // 用 webhook 的真实模板拼一行日志，喂给 api 的解析器 —— 真正的端到端契约测试
    const img = true
    const content = '端到端契约测试\n第二行'
    const text = content
    const synth = 'msg: type=' + 'C2C_MESSAGE_CREATE' +
      ' content=' + JSON.stringify(content) +
      ' text=' + JSON.stringify(text) +
      ' img=' + (img ? 'Y' : 'N')
    const jq = extractBlock(apiSrc, '_jsonUnquote')
    const pb = extractBlock(apiSrc, '_parseMsgLogLine')
    const parse = new Function(jq + '\n' + pb + '\nreturn _parseMsgLogLine')()
    const got = parse(synth)
    check(got && got.type === 'C2C_MESSAGE_CREATE', '按 webhook 模板合成的日志能被 api 解析出 type')
    check(got && got.text === content, '往返一致：text 原文无损（含换行）')
    check(got && got.img === true, '往返一致：img 标记正确')
  }

  // ── ⑦ 源码级防漂移（查询必须走索引、只读不写）──
  console.log('\n⑦ 源码级防漂移')
  {
    const body = stripComments(extractBlock(apiSrc, 'handleDashboardMessages'))
    check(body.indexOf('orderBy(') >= 0 && body.indexOf("orderBy('_createTime'") >= 0,
      '必须 orderBy(_createTime) —— 与 where 同字段才能复用 _createTime(-1) 索引')
    check(body.indexOf("_.gte(today0)") >= 0 || body.indexOf('_.gte(') >= 0,
      '必须按时间范围收敛（_.gte），不能整表拉取')
    check(body.indexOf('withTimeout(') >= 0, 'DB 读取必须包 withTimeout（云函数 15s 上限）')
    check(!/\bwhere\s*\(\s*\{\s*botAppId/.test(body),
      '禁止 where({botAppId}) 查 bot_logs —— bot_logs 无该索引，22 万行会全表扫描')
    check(body.indexOf('.add(') === -1 && body.indexOf('.update(') === -1 && body.indexOf('.remove(') === -1,
      'handler 必须只读（不得写入/更新/删除任何集合）')
    check(body.indexOf('return fail(') >= 0, '异常路径返回 fail 而非抛出')
    check(/^msg: type=/.test(L_BIND) && apiSrc.indexOf("'msg: type='") >= 0,
      '解析器前缀常量与样本一致')
    check(apiSrc.indexOf("case 'dashboard/messages'") >= 0, '路由已挂载 dashboard/messages')
    // 防「把响应写成数组」——前端依赖 { list, total, scenes }
    check(body.indexOf('scenes') >= 0 && body.indexOf('hasMore') >= 0, '响应含 scenes / hasMore 契约字段')
  }

  // ── ⑧ 前端契约（卡片可点 + 弹窗字段绑定）──
  console.log('\n⑧ 前端契约')
  {
    const wxmlCode = mpWxml.replace(/<!--[\s\S]*?-->/g, '')  // 剥 WXML 注释，避免注释里的旧写法误报
    check(/bindtap="showMessagesModal"/.test(wxmlCode), '「今日消息」卡片已绑定点击事件')
    check(/messagesModal\.visible/.test(wxmlCode), '弹窗受 messagesModal.visible 控制')
    check(/wx:for="\{\{messagesModal\.list\}\}"/.test(wxmlCode), '弹窗渲染 messagesModal.list')
    check(/messagesModal\.scenes\.group/.test(wxmlCode) && /messagesModal\.scenes\.c2c/.test(wxmlCode),
      '摘要展示群/单聊分布')
    check(/messagesModal\.events\.total/.test(wxmlCode), '摘要展示今日入站事件数（空态解释用）')
    check(/item\.timeText/.test(wxmlCode) && /item\.text/.test(wxmlCode),
      '逐条渲染后端算好的 timeText / text')
    check(/bindtap="hideMessagesModal"/.test(wxmlCode), '弹窗可关闭')
    check(/data-scene="all"/.test(wxmlCode) && /data-scene="group"/.test(wxmlCode) && /data-scene="c2c"/.test(wxmlCode),
      '弹窗含「全部 / 群聊 / 单聊」场景切换入口（后端已支持 scene 参数，前端须有入口）')
    check(/bindtap="switchMsgScene"/.test(wxmlCode), '场景切换绑定 switchMsgScene')

    check(/showMessagesModal\s*\(/.test(mpJs), 'dashboard.js 有 showMessagesModal')
    check(/hideMessagesModal\s*\(/.test(mpJs), 'dashboard.js 有 hideMessagesModal')
    check(/_loadMessages\s*\(/.test(mpJs), 'dashboard.js 有 _loadMessages')
    check(/switchMsgScene\s*\(/.test(mpJs), 'dashboard.js 有 switchMsgScene')
    check(mpJs.indexOf("api.call('dashboard/messages'") >= 0,
      '前端调用 dashboard/messages（与后端 action 名一致）')
    check(mpJs.indexOf('messagesModal') >= 0 && /resetMsgModal|visible: false/.test(mpJs),
      '弹窗状态可复位（页面复用时不残留）')

    // ── 兜底：今日为空时改看「最近消息」（非今日数据必须被明确标注，不许伪装）──
    check(/bindtap="showRecentMessages"/.test(wxmlCode), '今日为空时提供「查看最近消息」兜底入口')
    check(/bindtap="backToToday"/.test(wxmlCode), '兜底视图可切回「只看今日」')
    check(/messagesModal\.range==='recent'/.test(wxmlCode), '兜底视图带明确的「非今日」标注')
    check(/showRecentMessages\s*\(/.test(mpJs) && /backToToday\s*\(/.test(mpJs),
      'dashboard.js 有 showRecentMessages / backToToday')
    check(/range/.test(mpJs) && /range:\s*'recent'/.test(mpJs), '请求携带 range 参数')
    check(/range === 'recent'/.test(apiSrc), '后端支持 range=recent（窗口改为「最近若干条」）')
    check(/truncated:\s*range === 'today'/.test(apiSrc), '触顶提示只对「今日」模式生效（recent 模式触顶属预期）')
  }

  console.log('\n==============================================')
  if (failures === 0) console.log('✅ 全部通过')
  else console.log('❌ 失败 ' + failures + ' 条')
  console.log('==============================================')
  process.exit(failures === 0 ? 0 : 1)
}

main().catch(e => { console.error('断言脚本异常: ' + (e && e.stack || e)); process.exit(2) })
