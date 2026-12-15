// 桌面端「按钮配置及点击响应」引擎层真跑守卫
// 用假 db 真跑 keyboard.js / interactionEngine.js 的转换、校验、点击分发、落库、配置读写与隔离。
// 运行：node server/scripts/verify-interaction.js
'use strict'

const kb = require('../src/keyboard')
const engine = require('../src/interactionEngine')

const COL_LOGS = 'interaction_logs'

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass += 1; console.log('[ OK ] ' + name) }
  else { fail += 1; console.log('[FAIL] ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')) }
}
function eq(name, a, b) { ok(name, a === b, { got: a, want: b }) }
function deep(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), { got: a, want: b }) }

// ── 假 db：内存模式，仅支持 findOne / find().toArray() / insertOne / updateOne / deleteOne / countDocuments ──
function makeDb() {
  const store = new Map()
  function match(doc, q) {
    if (!q) return true
    return Object.keys(q).every(function (k) {
      const v = q[k]
      if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v)) {
        return JSON.stringify(doc[k]) === JSON.stringify(v)
      }
      return doc[k] === v
    })
  }
  function collection(name) {
    if (!store.has(name)) store.set(name, [])
    const arr = store.get(name)
    return {
      findOne: async function (q) {
        return arr.find(function (d) { return match(d, q) }) || null
      },
      find: function (q) {
        return { toArray: async function () { return arr.filter(function (d) { return match(d, q) }) } }
      },
      insertOne: async function (doc) {
        arr.push(Object.assign({}, doc))
        return { insertedId: arr.length }
      },
      updateOne: async function (q, upd) {
        const d = arr.find(function (x) { return match(x, q) })
        if (!d) return { matchedCount: 0 }
        Object.assign(d, (upd && upd.$set) || {})
        return { matchedCount: 1 }
      },
      deleteOne: async function (q) {
        const i = arr.findIndex(function (x) { return match(x, q) })
        if (i < 0) return { deletedCount: 0 }
        arr.splice(i, 1)
        return { deletedCount: 1 }
      },
      countDocuments: async function (q) {
        return arr.filter(function (d) { return match(d, q) }).length
      }
    }
  }
  return { collection: collection, _store: store }
}

// ── 小工具 ──
function btn(id, label, data) {
  return {
    id: id,
    render_data: { label: label, visited_label: label, style: 1 },
    action: { type: 2, permission: { type: 2 }, data: data, enter: true, reply: false }
  }
}
function officialOf(rows) { return { content: { rows: rows } } }
function clickEvent(data, extra) {
  return {
    t: 'INTERACTION_CREATE',
    d: {
      data: {
        resolved: Object.assign({ button_data: data, button_id: 'b1' }, extra || {})
      }
    }
  }
}
const CRED = { appId: 'app_1', ownerUserId: 'u_1' }

const shorthand = [
  [{ label: '帮助', data: '帮助' }, { label: '在线', data: '在线', enter: false }],
  [{ label: '分享', data: 'https://qm.qq.com/q/abc' }]
]
const official = officialOf([
  { buttons: [btn('x', 'A', 'A')] }
])

async function main() {
  // ══ 0. 前置断言：提取数 > 0 ══
  let defs = []
  try {
    // 真源 = 桌面端后端运行时实际加载的 commandDefs；不能再指向 cloudfunctions 的
    // 云端旧副本（迁移后那份只是历史归档，删掉云函数目录不应让本守卫失效）。
    defs = require('../src/data/commandDefs').COMMAND_DEFS || []
  } catch (e) { defs = [] }
  ok('前置：命令定义条数 > 0', defs.length > 0, defs.length)
  ok('前置：交互事件类型数组长度 >= 5', engine.INTERACTION_EVENTS.length >= 5, engine.INTERACTION_EVENTS.length)
  ok('isInteractionEvent 命中官方 INTERACTION_CREATE', engine.isInteractionEvent('INTERACTION_CREATE') === true)
  ok('isInteractionEvent 命中容错别名', engine.isInteractionEvent('C2C_INTERACTION_CREATE') === true && engine.isInteractionEvent('MESSAGE_BUTTON_CLICK') === true)
  ok('isInteractionEvent 拒绝普通消息事件', engine.isInteractionEvent('C2C_MESSAGE_CREATE') === false)
  eq('MAX_ROWS / MAX_PER_ROW = 5x3', kb.MAX_ROWS + 'x' + kb.MAX_PER_ROW, '5x3')
  ok('防御性 require 生效：getReplyCatalog().resolve 是函数', typeof engine.getReplyCatalog().resolve === 'function')

  // ══ 1. toOfficial ══
  eq('toOfficial(null) === null', kb.toOfficial(null), null)
  eq('toOfficial(undefined) === null', kb.toOfficial(undefined), null)
  const off = kb.toOfficial(shorthand)
  ok('简写数组 → 官方结构 content.rows', !!(off && off.content && Array.isArray(off.content.rows)))
  eq('简写 2 行', off.content.rows.length, 2)
  eq('简写第 1 行 2 个按钮', off.content.rows[0].buttons.length, 2)
  const b00 = off.content.rows[0].buttons[0]
  eq('稳定 id btn_r0c0', b00.id, 'btn_r0c0')
  eq('稳定 id btn_r1c0', off.content.rows[1].buttons[0].id, 'btn_r1c0')
  eq('render_data.label', b00.render_data.label, '帮助')
  eq('render_data.visited_label', b00.render_data.visited_label, '帮助')
  eq('render_data.style', b00.render_data.style, 1)
  eq('action.type', b00.action.type, 2)
  eq('action.permission.type', b00.action.permission.type, 2)
  eq('action.unsupport_tips', b00.action.unsupport_tips, '请更新QQ版本以使用此功能')
  eq('action.data', b00.action.data, '帮助')
  eq('action.enter 默认 true', b00.action.enter, true)
  eq('action.reply === false', b00.action.reply, false)
  eq('简写 enter:false 透传', off.content.rows[0].buttons[1].action.enter, false)
  eq('链接 data 原样保留', off.content.rows[1].buttons[0].action.data, 'https://qm.qq.com/q/abc')
  deep('稳定 id：两次转换结果一致', off, kb.toOfficial(shorthand))
  // 官方结构：2026-11-17 起不再「同引用透传」，而是**补字段后返回新对象**——
  // 点歌卡事故：手搓官方结构缺 id，客户端把点击降级成「只填输入框」。规范化必须发生在发送前。
  const offPass = kb.toOfficial(official)
  ok('官方结构发送前被规范化（不再同引用透传）', offPass !== official)
  eq('官方结构原 id 保留', offPass.content.rows[0].buttons[0].id, 'x')
  eq('官方结构 data 原样', offPass.content.rows[0].buttons[0].action.data, 'A')
  eq('官方结构补齐 enter:true（点击即发送）', offPass.content.rows[0].buttons[0].action.enter, true)
  ok('官方结构入参不被就地改写（不污染调用方缓存）', official.content.rows[0].buttons[0].visited_label === undefined)
  ok('fromMenuConfig 官方结构透传', kb.fromMenuConfig(official) === official)

  // 截断（临时静音 console.warn，保持输出干净）
  const origWarn = console.warn
  console.warn = function () {}
  const trunc0 = kb.getTruncations().length
  const sixRows = []
  for (let i = 0; i < 6; i++) sixRows.push([{ label: 'R' + i, data: 'D' + i }])
  const t6 = kb.toOfficial(sixRows)
  const t4 = kb.toOfficial([[{ label: 'a', data: '1' }, { label: 'b', data: '2' }, { label: 'c', data: '3' }, { label: 'd', data: '4' }]])
  console.warn = origWarn
  eq('6 行截断到 5 行', t6.content.rows.length, 5)
  eq('4 个按钮截断到 3 个', t4.content.rows[0].buttons.length, 3)
  ok('截断有记录', kb.getTruncations().length >= trunc0 + 2, kb.getTruncations().length - trunc0)

  // ══ 2. validate ══
  const vOk = kb.validate(official)
  ok('validate 合法键盘 ok=true', vOk.ok === true, vOk.errors)
  eq('validate rows 计数', vOk.rows, 1)
  eq('validate buttons 计数', vOk.buttons, 1)
  const overRows = officialOf([])
  for (let i = 0; i < 6; i++) overRows.content.rows.push({ buttons: [btn('r' + i, 'L' + i, 'D' + i)] })
  const vOverRows = kb.validate(overRows)
  ok('validate 超行报错', vOverRows.ok === false && vOverRows.errors.some(function (e) { return e.indexOf('行数') >= 0 }), vOverRows.errors)
  const vOverCol = kb.validate(officialOf([{ buttons: [btn('a', 'A', '1'), btn('b', 'B', '2'), btn('c', 'C', '3'), btn('d', 'D', '4')] }]))
  ok('validate 超列报错', vOverCol.ok === false && vOverCol.errors.some(function (e) { return e.indexOf('按钮数') >= 0 }), vOverCol.errors)
  ok('validate 缺 action.data 报错', kb.validate(officialOf([{ buttons: [btn('a', 'A', '')] }])).ok === false)
  ok('validate label 空报错', kb.validate(officialOf([{ buttons: [btn('a', '', '1')] }])).ok === false)
  const vDup = kb.validate(officialOf([{ buttons: [btn('dup', 'A', '1'), btn('dup', 'B', '2')] }]))
  ok('validate 重复 id 报错', vDup.ok === false && vDup.errors.some(function (e) { return e.indexOf('重复') >= 0 }), vDup.errors)

  // ══ 3. fromMenuConfig ══
  const cRows = kb.fromMenuConfig({ rows: [[{ label: 'A', data: '1' }, { label: 'B', data: '2' }]] })
  ok('fromMenuConfig {rows} → 官方结构', !!(cRows && cRows.content && cRows.content.rows.length === 1))
  const cItems = kb.fromMenuConfig({ items: [
    { label: '1', data: 'd1' }, { label: '2', data: 'd2' }, { label: '3', data: 'd3' }, { label: '4', data: 'd4' }
  ] })
  eq('fromMenuConfig {items} 切成 2 行', cItems.content.rows.length, 2)
  eq('{items} 首行 3 个', cItems.content.rows[0].buttons.length, 3)
  eq('{items} 次行 1 个', cItems.content.rows[1].buttons.length, 1)
  ok('fromMenuConfig 简写数组', kb.fromMenuConfig(shorthand).content.rows.length === 2)
  const cPanels = kb.fromMenuConfig({ panels: [
    { type: 'command', name: '在线', command: '在线' },
    { type: 'link', name: '加群', url: 'https://qm.qq.com/q/x' }
  ] })
  eq('{panels} name → label', cPanels.content.rows[0].buttons[0].render_data.label, '在线')
  eq('{panels} command → data', cPanels.content.rows[0].buttons[0].action.data, '在线')
  eq('{panels} link url → data', cPanels.content.rows[0].buttons[1].action.data, 'https://qm.qq.com/q/x')
  const cButtons = kb.fromMenuConfig({ buttons: [{ type: 'send_message', name: '帮助', send_message: '帮助' }] })
  eq('{buttons} send_message → data', cButtons.content.rows[0].buttons[0].action.data, '帮助')
  eq('{buttons} name → label', cButtons.content.rows[0].buttons[0].render_data.label, '帮助')
  eq('fromMenuConfig(null) === null', kb.fromMenuConfig(null), null)

  // ══ 4. buttonDataOf：逐级容错 ══
  const evA = { t: 'INTERACTION_CREATE', d: { data: { resolved: { button_data: '帮助', button_id: 'idA' } } } }
  const evB = { d: { data: { resolved: { data: '在线' } } } }
  const evC = { d: { button_data: '菜单', buttonId: 'idC' } }
  const evD = { d: { data: '帮助' } }
  const evE = { button_data: '花园', data: '不该用这个' }
  const evF = { d: { data: { resolved: { enter: false, button_data: '天气 ' } } } }
  eq('形态A d.data.resolved.button_data', kb.buttonDataOf(evA).data, '帮助')
  eq('形态A buttonId', kb.buttonDataOf(evA).buttonId, 'idA')
  eq('形态B d.data.resolved.data', kb.buttonDataOf(evB).data, '在线')
  eq('形态C d.button_data', kb.buttonDataOf(evC).data, '菜单')
  eq('形态C buttonId', kb.buttonDataOf(evC).buttonId, 'idC')
  eq('形态D d.data 字符串', kb.buttonDataOf(evD).data, '帮助')
  eq('形态E 顶层 button_data 优先', kb.buttonDataOf(evE).data, '花园')
  eq('形态F enter:false', kb.buttonDataOf(evF).enter, false)
  eq('形态F data', kb.buttonDataOf(evF).data, '天气 ')
  const parsed = kb.buttonDataOf(evA)
  ok('返回字段齐全 {data,enter,buttonId,raw}', ['data', 'enter', 'buttonId', 'raw'].every(function (k) {
    return Object.prototype.hasOwnProperty.call(parsed, k)
  }))
  ok('raw 为原始事件体', parsed.raw === evA)
  eq('取不到返回 null（无关事件）', kb.buttonDataOf({ d: { foo: 1 } }), null)
  eq('取不到返回 null（空事件）', kb.buttonDataOf(null), null)

  // ══ 5. isLink ══
  ok('isLink http', kb.isLink('http://a.com') === true)
  ok('isLink https', kb.isLink('https://a.com/x') === true)
  ok('isLink 拒绝普通文本', kb.isLink('帮助') === false)
  ok('isLink 拒绝空', kb.isLink('') === false && kb.isLink(null) === false)

  // ══ 6. handleInteraction ══
  const db1 = makeDb()
  const rLink = await engine.handleInteraction({ db: db1, cred: CRED, event: clickEvent('https://qm.qq.com/q/x'), ctx: { ownerUserId: 'u_1' } })
  ok('链接按钮 handled=true', rLink.handled === true)
  ok('链接按钮文案', rLink.content === '请在浏览器打开链接：https://qm.qq.com/q/x', rLink.content)
  eq('链接按钮 keyboard 为 null', rLink.keyboard, null)
  eq('链接按钮 msgType', rLink.msgType, 0)

  let resolveCalls = 0
  const db2 = makeDb()
  const rEnter = await engine.handleInteraction({
    db: db2, cred: CRED, event: clickEvent('天气 ', { enter: false }),
    ctx: { ownerUserId: 'u_1', resolve: async function () { resolveCalls += 1; return { content: '不该执行' } } }
  })
  ok('enter:false handled=true', rEnter.handled === true)
  ok('enter:false 文案', rEnter.content === '已为你填好指令前缀，请补上参数后发送：天气 ', rEnter.content)
  eq('enter:false 不执行命令（resolve 0 次）', resolveCalls, 0)

  let hitArgs = null
  const db3 = makeDb()
  const rHit = await engine.handleInteraction({
    db: db3, cred: CRED, event: clickEvent('在线'),
    ctx: { ownerUserId: 'u_1', resolve: async function (text) { hitArgs = text; return { content: '在线正常', keyboard: [[{ label: '再来', data: '在线' }]], msgType: 2 } } }
  })
  ok('命令按钮命中 handled=true', rHit.handled === true)
  eq('命令按钮 content', rHit.content, '在线正常')
  ok('命令按钮 keyboard 已转官方', !!(rHit.keyboard && rHit.keyboard.content && rHit.keyboard.content.rows.length === 1))
  eq('命令按钮 msgType', rHit.msgType, 2)
  eq('resolve 收到 data 文本', hitArgs, '在线')

  const db4 = makeDb()
  const rMiss = await engine.handleInteraction({
    db: db4, cred: CRED, event: clickEvent('__no_such_cmd__'),
    ctx: { resolve: async function () { return null } }
  })
  ok('未命中 handled=false', rMiss.handled === false, rMiss)
  eq('未命中 content 为空', rMiss.content, '')

  const db5 = makeDb()
  const rNo = await engine.handleInteraction({ db: db5, cred: {}, event: clickEvent('在线'), ctx: { resolve: async function () { return { content: 'X' } } } })
  ok('缺 botAppId 拒绝 handled=false', rNo.handled === false)
  eq('缺 botAppId note', rNo.note, '未绑定激活机器人')
  eq('缺 botAppId 不落库', db5._store.has(COL_LOGS) ? db5._store.get(COL_LOGS).length : 0, 0)

  const db6 = makeDb()
  await engine.handleInteraction({ db: db6, cred: CRED, event: clickEvent('在线'), ctx: { ownerUserId: 'u_9', resolve: async function () { return { content: 'OK' } } } })
  const logs6 = db6._store.get(COL_LOGS) || []
  eq('点击真落 interaction_logs 1 条', logs6.length, 1)
  const L = logs6[0] || {}
  ok('日志字段齐全', ['botAppId', 'ownerUserId', 'buttonId', 'data', 'createdAt', 'handled', 'replySource'].every(function (k) {
    return Object.prototype.hasOwnProperty.call(L, k)
  }), Object.keys(L))
  eq('日志 botAppId 隔离', L.botAppId, 'app_1')
  eq('日志 ownerUserId', L.ownerUserId, 'u_9')
  eq('日志 buttonId', L.buttonId, 'b1')
  eq('日志 data', L.data, '在线')
  eq('日志 handled', L.handled, true)
  eq('日志 replySource', L.replySource, 'replyCatalog')
  ok('日志 createdAt 是有效时间', !isNaN(new Date(L.createdAt).getTime()))

  const db7 = makeDb()
  const origCollection = db7.collection
  db7.collection = function (name) {
    const c = origCollection.call(db7, name)
    if (name === COL_LOGS) c.insertOne = async function () { throw new Error('db down') }
    return c
  }
  const rFail = await engine.handleInteraction({ db: db7, cred: CRED, event: clickEvent('https://a.com'), ctx: {} })
  ok('落库失败不影响回复', rFail.handled === true && rFail.content.indexOf('请在浏览器打开链接：') === 0, rFail)

  const db8 = makeDb()
  await engine.handleInteraction({ db: db8, cred: CRED, event: clickEvent('__miss__'), ctx: { resolve: async function () { return null } } })
  await engine.handleInteraction({ db: db8, cred: CRED, event: clickEvent('https://x.com'), ctx: {} })
  await engine.handleInteraction({ db: db8, cred: CRED, event: clickEvent('天气 ', { enter: false }), ctx: {} })
  const srcs = (db8._store.get(COL_LOGS) || []).map(function (x) { return x.replySource }).join(',')
  eq('replySource 区分 miss/link/enter_false', srcs, 'miss,link,enter_false')

  const db9 = makeDb()
  let noThrow = true
  let r9
  try {
    r9 = await engine.handleInteraction({ db: db9, cred: CRED, event: clickEvent('在线'), ctx: {} })
  } catch (e) { noThrow = false }
  ok('无注入调用也不崩溃（防御性 require 真生效）', noThrow && typeof (r9 && r9.handled) === 'boolean')

  // ══ 7. saveButtonConfig / getButtonConfig ══
  const dbC = makeDb()
  const cfg = [[{ label: '帮助', data: '帮助' }, { label: '在线', data: '在线' }]]
  const saved = await engine.saveButtonConfig(dbC, CRED, cfg)
  const got = await engine.getButtonConfig(dbC, CRED)
  ok('save 返回官方结构', !!(saved && saved.content && saved.content.rows))
  deep('save/get 往返一致', got, saved)
  const cfgRows = dbC._store.get('bot_config') || []
  eq('配置写入 bot_config 一条', cfgRows.length, 1)
  eq('配置 type 分区', cfgRows[0].type, 'button_config')
  eq('配置 botAppId', cfgRows[0].botAppId, 'app_1')
  await engine.saveButtonConfig(dbC, CRED, { items: [{ label: 'A', data: 'a' }] })
  eq('二次保存走 updateOne 不重复', (dbC._store.get('bot_config') || []).length, 1)
  const got2 = await engine.getButtonConfig(dbC, CRED)
  ok('二次保存后内容已更新', got2.content.rows[0].buttons[0].action.data === 'a', got2)
  eq('按 botAppId 隔离：换 cred 读不到', await engine.getButtonConfig(dbC, { appId: 'app_2' }), null)
  eq('缺 appId 时 save 返回 null', await engine.saveButtonConfig(dbC, {}, cfg), null)
  eq('缺 appId 时 get 返回 null', await engine.getButtonConfig(dbC, {}), null)

  // ══ 8. listLogs ══
  const dbL = makeDb()
  const logsColl = dbL.collection(COL_LOGS)
  const t0 = Date.now()
  for (let i = 0; i < 4; i++) {
    await logsColl.insertOne({ botAppId: 'app_1', ownerUserId: 'u', buttonId: 'b' + i, data: 'd' + i, createdAt: new Date(t0 + i * 1000), handled: true, replySource: 'replyCatalog' })
  }
  await logsColl.insertOne({ botAppId: 'app_2', buttonId: 'x', data: 'dx', createdAt: new Date(t0 + 99999), handled: true, replySource: 'link' })
  const all = await engine.listLogs(dbL, CRED, 50)
  eq('listLogs 只返回本 appId（4 条）', all.length, 4)
  ok('listLogs 倒序', all.every(function (x, i) {
    return i === 0 || new Date(all[i - 1].createdAt).getTime() >= new Date(x.createdAt).getTime()
  }))
  eq('listLogs 最新一条 data', all[0].data, 'd3')
  const lim = await engine.listLogs(dbL, CRED, 2)
  eq('listLogs limit=2 生效', lim.length, 2)
  eq('listLogs limit 取最新 2 条', lim[0].data + ',' + lim[1].data, 'd3,d2')
  eq('listLogs 缺 appId 返回空', (await engine.listLogs(dbL, {}, 10)).length, 0)

  // ══ 9. previewKeyboard ══
  const pv = engine.previewKeyboard(shorthand)
  ok('previewKeyboard 返回 keyboard + validation', !!(pv.keyboard && pv.validation))
  ok('previewKeyboard 合法配置 validation.ok', pv.validation.ok === true, pv.validation.errors)
  const pvBad = engine.previewKeyboard({ items: [{ label: '', data: 'x' }] })
  ok('previewKeyboard 非法配置 validation.ok=false', pvBad.validation.ok === false, pvBad.validation.errors)

  console.log('=== ' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail > 0) process.exit(1)
}

main().catch(function (e) {
  console.error('[FAIL] 守卫运行时异常', e && e.stack ? e.stack : e)
  fail += 1
  console.log('=== ' + pass + ' 通过 / ' + fail + ' 失败 ===')
  process.exit(1)
})
