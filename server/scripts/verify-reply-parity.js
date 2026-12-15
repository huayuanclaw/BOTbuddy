/**
 * 自动回复文案与触发条件 · 一致性守卫（真跑）
 * ─────────────────────────────────────────────────────────
 * Node 真 require 桌面端数据层与引擎层，断言数据完整性与引擎行为。
 * 运行：node server/scripts/verify-reply-parity.js
 *
 * 说明：任务描述里写「218 条命令」，实际 command_defs.js 为 221 条；
 * 本守卫按「以实际文件为准」断言 >=218 且与数据源长度一致。
 */

const { COMMAND_DEFS } = require('../src/data/commandDefs')
const commandCatalog = require('../src/data/commandCatalog')
const menu = require('../src/data/menuCatalog')
const tools = require('../src/data/groupToolsCatalog')
const reply = require('../src/replyCatalog')

let pass = 0
let fail = 0

function ok(cond, label) {
  if (cond) {
    pass++
  } else {
    fail++
    console.error('  ✗ ' + label)
  }
}
function eq(actual, expected, label) {
  ok(actual === expected, label + '（期望 ' + JSON.stringify(expected) + '，实得 ' + JSON.stringify(actual) + '）')
}

// 假 db：实现内存模式兼容的 findOne / find().toArray()，
// matchQuery 支持 等值 / $gte / $gt / $lte / $ne / $in / $exists / $regex
function makeDb(docs) {
  function matchQuery(doc, q) {
    for (const k of Object.keys(q)) {
      const cond = q[k]
      const v = doc[k]
      if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof RegExp)) {
        if ('$ne' in cond && v === cond.$ne) return false
        if ('$in' in cond && !cond.$in.includes(v)) return false
        if ('$exists' in cond && (v !== undefined && v !== null) !== !!cond.$exists) return false
        if ('$gte' in cond && !(v >= cond.$gte)) return false
        if ('$gt' in cond && !(v > cond.$gt)) return false
        if ('$lte' in cond && !(v <= cond.$lte)) return false
        if ('$regex' in cond && !new RegExp(cond.$regex).test(String(v == null ? '' : v))) return false
      } else if (cond instanceof RegExp) {
        if (!cond.test(String(v == null ? '' : v))) return false
      } else if (v !== cond) {
        return false
      }
    }
    return true
  }
  return {
    collection(name) {
      const rows = docs[name] || []
      return {
        findOne: async (q) => rows.find(r => matchQuery(r, q)) || null,
        find: (q) => ({ toArray: async () => rows.filter(r => matchQuery(r, q)) }),
        countDocuments: async (q) => rows.filter(r => matchQuery(r, q)).length
      }
    }
  }
}

async function main() {
  // ── 前置：提取数 > 0，防止空数据全绿 ────────────────────
  const s = reply.stats()
  ok(s.commands > 0, '前置：commands > 0')
  ok(s.withKeyboard > 0, '前置：withKeyboard > 0')
  ok(s.aliases > 0, '前置：aliases > 0')
  ok(s.categories > 0, '前置：categories > 0')
  ok(s.tiles > 0, '前置：tiles > 0')
  ok(s.slots > 0, '前置：slots > 0')

  // ── 统计口径 ───────────────────────────────────────────
  ok(Array.isArray(COMMAND_DEFS), '前置：COMMAND_DEFS 是数组')
  eq(s.commands, COMMAND_DEFS.length, 'stats.commands 与数据源长度一致')
  ok(s.commands >= 218, '命令数 >= 218（实际 ' + s.commands + '）')
  // 2026-11-17：群工具 41 个功能项全部补上动作键盘（点分类→点功能→直接操作），
  // 带键盘命令数 67 → 91。数字随真源走，改 commandDefs 键盘时必须同步这里。
  eq(s.withKeyboard, 91, '91 套键盘')
  ok(s.aliases > 0, '别名数量 > 0（实际 ' + s.aliases + '）')
  eq(tools.CATEGORIES.length, 4, '4 大分类')
  eq(tools.ALL_ITEMS.length, 23, '23 磁贴')
  eq(s.tiles, 23, 'stats.tiles === 23')
  ok(menu.KNOWN_CMD_SLOTS.length > 0, 'KNOWN_CMD_SLOTS 非空')
  // 2026-11-11：主菜单早已由 3 钮扩为 15 钮（5 行 × 3 列，QQ 官方键盘上限），期望值随真源同步
  eq(menu.MAIN_MENU_L1.length, 15, '15 个一级主菜单项（5×3 键盘上限）')
  ok(menu.MENU_CATEGORIES.length >= 1, 'MENU_CATEGORIES 非空')
  // 2026-11-07：关联小程序停运，旧 https://m.q.qq.com/... 是死链。
  // 常量名保留以免破坏引用方，值改指本机花园指令；按钮仍走同一入口位。
  ok(menu.MINI_PROGRAM_LINK === '花园游戏' && menu.MINI_PROGRAM_LINK.indexOf('http') < 0,
    'MINI_PROGRAM_LINK 已改指本机花园指令（不再是停运小程序短链）')
  eq(typeof commandCatalog.getDefaultTemplate, 'function', 'commandCatalog 可加载且导出 getDefaultTemplate')

  // ── 命令字段与键盘结构 ─────────────────────────────────
  ok(COMMAND_DEFS.every(d => typeof d.n === 'string' && d.n.length > 0), '每条 def 的 n 齐全')
  ok(COMMAND_DEFS.every(d => typeof d.r === 'string'), '每条 def 的 r 齐全')
  ok(COMMAND_DEFS.every(d => typeof d.m === 'string' && d.m.length > 0), '每条 def 的 m 齐全')
  eq(COMMAND_DEFS.filter(d => d.k).length, s.withKeyboard, '带 k 数与 withKeyboard 一致')
  let badKeyboard = 0
  let buttonCount = 0
  for (const d of COMMAND_DEFS) {
    if (!d.k) continue
    const rows = d.k && d.k.content && d.k.content.rows
    if (!Array.isArray(rows)) { badKeyboard++; continue }
    for (const row of rows) {
      if (!Array.isArray(row.buttons)) { badKeyboard++; continue }
      for (const b of row.buttons) {
        buttonCount++
        if (!b.action || typeof b.action.data === 'undefined') badKeyboard++
        if (!b.render_data || typeof b.render_data.label === 'undefined') badKeyboard++
      }
    }
  }
  eq(badKeyboard, 0, '每条键盘 rows/buttons/action.data 结构合法')
  ok(buttonCount > 0, '键盘按钮被真实遍历（' + buttonCount + ' 个）')

  // ── 归一化 ─────────────────────────────────────────────
  eq(reply.normalize('/HELP'), 'help', 'normalize 去前导 / + 小写')
  eq(reply.normalize('  天气 上海  '), '天气 上海', 'normalize trim 且中文不变')
  eq(reply.normalize('/菜单 花园助手'), '菜单 花园助手', 'normalize 保留中文与空格')

  // ── matchCommand ───────────────────────────────────────
  const mMain = reply.matchCommand('天气')
  ok(!!mMain, '主名命中（天气）')
  eq(mMain && mMain.source, 'command_defs', 'matchCommand.source === command_defs')
  ok(reply.matchCommand('weather'), '别名命中（weather）')
  ok(reply.matchCommand('help'), '别名命中（help）')
  const mArg = reply.matchCommand('天气 上海')
  ok(!!mArg, '带参数命中（天气 上海）')
  eq(mArg && mArg.arg, '上海', '带参数返回 arg')
  const mArg2 = reply.matchCommand('真心话 题库')
  ok(!!mArg2, '带参数命中（真心话 题库）')
  eq(mArg2 && mArg2.arg, '题库', '带参数返回 arg（题库）')
  ok(reply.matchCommand('/天气'), '前导 / 命中（/天气）')
  ok(reply.matchCommand('/HELP'), '前导 / + 大小写命中（/HELP）')
  eq(reply.matchCommand('HELP') && reply.matchCommand('HELP').name, '帮助', '大小写命中（HELP → 帮助）')
  ok(reply.matchCommand('菜单 花园助手'), '全串命中（菜单 花园助手）')
  eq(reply.normalize('菜单 花园助手'), reply.normalize(reply.matchCommand('菜单 花园助手').name), '全串命中名与输入一致')
  eq(reply.matchCommand('zzz不存在'), null, '未命中返回 null')
  const mFields = reply.matchCommand('天气')
  ok(mFields && ['name', 'aliases', 'desc', 'module', 'reply', 'keyboard', 'source']
    .every(k => Object.prototype.hasOwnProperty.call(mFields, k)), 'matchCommand 返回字段齐全')

  // ── builtinDefaults ────────────────────────────────────
  const bd = reply.builtinDefaults('小明')
  eq(Object.keys(bd).length, 4, 'builtinDefaults 4 条')
  ok(bd['帮助'] && bd['菜单'] && bd['在线'] && bd['分享链接'], 'builtinDefaults 4 个 key 齐全')
  ok(bd['菜单'].content.includes('小明'), 'builtinDefaults 用 nick 拼问候语')
  eq(bd['帮助'].content, bd['菜单'].content, '帮助 / 菜单 文案一致')
  ok(bd['在线'].content.includes('运行正常'), '在线文案正确')
  ok(bd['分享链接'].content.includes('BOTbuddy'), '分享链接文案正确')

  // ── lookupTemplate 四级优先级（假 db 真跑） ──────────────
  const ctx = { nick: '小明', botAppId: 'bot-1' }
  const ccDoc = { name: '帮助', botAppId: 'bot-1', reply: 'CC:{nick}', keyboard: null, enabled: true }
  const ovDoc = { key: 'builtin:帮助', type: 'builtin_override', botAppId: 'bot-1', reply: 'OV:{nick}' }
  const mdDoc = { slot: '帮助', botAppId: 'bot-1', content: 'MD:{nick}' }

  const t0 = await reply.lookupTemplate(makeDb({}), '帮助', ctx)
  ok(!!t0, '第 4 级：空库仍返回内置默认')
  eq(t0 && t0._source, 'builtin_default', '只有第 4 级时 _source=builtin_default')
  ok(t0 && t0.content.includes('主菜单'), '第 4 级 content 为主菜单')

  const t1 = await reply.lookupTemplate(makeDb({ md_templates: [mdDoc] }), '帮助', ctx)
  eq(t1 && t1._source, 'md_template', '第 3 级覆盖（md_template）')
  eq(t1 && t1.content, 'MD:小明', '第 3 级 {nick} 被替换')

  const t2 = await reply.lookupTemplate(makeDb({ md_templates: [mdDoc], command_overrides: [ovDoc] }), '帮助', ctx)
  eq(t2 && t2._source, 'builtin_override', '第 2 级覆盖第 3 级')
  eq(t2 && t2.content, 'OV:小明', '第 2 级 {nick} 被替换')

  const t3 = await reply.lookupTemplate(makeDb({
    md_templates: [mdDoc], command_overrides: [ovDoc], custom_commands: [ccDoc]
  }), '帮助', ctx)
  eq(t3 && t3._source, 'custom_command', '第 1 级覆盖全部')
  eq(t3 && t3.content, 'CC:小明', '第 1 级 {nick} 被替换')

  const tIso = await reply.lookupTemplate(makeDb({
    custom_commands: [Object.assign({}, ccDoc, { botAppId: 'bot-2' })],
    md_templates: [Object.assign({}, mdDoc, { botAppId: 'bot-2' })]
  }), '帮助', ctx)
  eq(tIso && tIso._source, 'builtin_default', 'botAppId 隔离生效，禁止回退系统机器人')

  const tDisabled = await reply.lookupTemplate(makeDb({
    custom_commands: [Object.assign({}, ccDoc, { enabled: false })]
  }), '帮助', ctx)
  eq(tDisabled, null, 'custom_commands 显式停用时不触发')

  // ── helpText / categoryByCmd / keyboardFor ──────────────
  const ht = reply.helpText()
  ok(ht.includes('花园助手'), 'helpText 含「花园助手」')
  ok(ht.includes('同城助手'), 'helpText 含「同城助手」')
  ok(ht.includes('群聊助手'), 'helpText 含「群聊助手」')
  eq(ht, reply.builtinDefaults()['菜单'].content, 'helpText 与主菜单 md 逐字一致')
  const cat = reply.categoryByCmd('群工具')
  ok(cat && typeof cat.md === 'string' && cat.md.length > 0, 'categoryByCmd 返回 md')
  ok(cat && Array.isArray(cat.keyboard), 'categoryByCmd 返回 keyboard')
  eq(reply.categoryByCmd('不存在'), null, 'categoryByCmd 未命中返回 null')
  ok(reply.keyboardFor('帮助'), 'keyboardFor(帮助) 命中')
  ok(reply.keyboardFor('帮助').content && Array.isArray(reply.keyboardFor('帮助').content.rows), 'keyboardFor 返回官方结构')
  eq(reply.keyboardFor('不存在'), null, 'keyboardFor 未命中返回 null')

  // ── toOfficialKeyboard ─────────────────────────────────
  const short = menu.mainMenuKeyboard()
  const off = reply.toOfficialKeyboard(short)
  ok(off && off.content && Array.isArray(off.content.rows), '简写转官方：content.rows 存在')
  eq(off.content.rows.length, 5, '简写转官方：5 行')
  ok(off.content.rows.every(r => r.buttons.length <= 3), '简写转官方：每行 <= 3')
  const b0 = off.content.rows[0].buttons[0]
  ok(b0.id && b0.render_data && typeof b0.render_data.label === 'string', '转换按钮字段齐全（id/render_data）')
  ok(b0.action && typeof b0.action.data === 'string' && typeof b0.action.enter === 'boolean', '转换按钮字段齐全（action.data/enter）')
  eq(reply.toOfficialKeyboard(short).content.rows[0].buttons[0].id, b0.id, '按钮 id 稳定生成')
  const big = []
  for (let i = 0; i < 7; i++) {
    big.push([
      { label: 'a' + i, data: 'd' }, { label: 'b', data: 'd' },
      { label: 'c', data: 'd' }, { label: 'e', data: 'd' }, { label: 'f', data: 'd' }
    ])
  }
  const bigOff = reply.toOfficialKeyboard(big)
  eq(bigOff.content.rows.length, 5, '行数上限 5 生效')
  ok(bigOff.content.rows.every(r => r.buttons.length === 3), '每行上限 3 生效')
  const realK = COMMAND_DEFS.find(d => d.k).k
  eq(reply.toOfficialKeyboard(realK), realK, '官方结构原样透传（同一引用）')

  // ── resolve 组合 ───────────────────────────────────────
  const dbEmpty = makeDb({})
  const r1 = await reply.resolve('帮助', dbEmpty, ctx)
  ok(r1 && r1._source === 'builtin_default', 'resolve ① 模板链命中')
  const r2 = await reply.resolve('天气 上海', dbEmpty, ctx)
  ok(r2 && r2._source === 'command_defs', 'resolve ② 命令库命中')
  eq(r2 && r2.arg, '上海', 'resolve 透传 arg')
  const r3 = await reply.resolve('zzz不存在', dbEmpty, ctx)
  eq(r3, null, 'resolve ④ 未命中返回 null（交给调用方兜底）')
  const r4 = await reply.resolve('帮助', makeDb({ custom_commands: [ccDoc] }), ctx)
  eq(r4 && r4._source, 'custom_command', 'resolve ① 自定义命令覆盖内置默认')

  console.log('=== ' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail > 0) process.exit(1)
}

main().catch((e) => {
  fail++
  console.error('  ✗ 守卫脚本异常：' + (e && e.stack || e))
  console.log('=== ' + pass + ' 通过 / ' + fail + ' 失败 ===')
  process.exit(1)
})
