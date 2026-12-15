/**
 * 「同城助手」二级按钮顺序同步守卫（真跑）
 * ─────────────────────────────────────────────────────────
 * 需求：软件命令库里点进「🏘️ 同城助手」后，二级按钮卡片的排列位置，
 *       必须与 QQ 机器人上显示的 15 钮位置一致；在软件里改位置 / 增加 /
 *       删除·隐藏 / 移动，机器人都要跟随（参照一级按钮 moduleOrder 的做法）。
 *
 * 真源：bot_config.command_order_override.order['menu_community']（有序命令 id）
 *      + custom_commands（新增 / 同名 enabled:false 隐藏）
 * 投射：server/src/communitySubmenu.js（纯逻辑）
 * 接入：server/src/replyCatalog.js → server/src/qqGateway.js
 *
 * 校验：真键盘结构 / 无覆盖逐字回退 / 覆盖按序 / 补末尾 / 隐藏移除 /
 *       新增按钮 / id 解析 / botAppId 隔离 / 异常回退 / 接入契约 / 变异翻红
 *
 * 运行：node scripts/verify-community-submenu-order.js
 */
const fs = require('fs')
const path = require('path')
const P = (p) => path.resolve(__dirname, '..', p)
const read = (p) => fs.readFileSync(p, 'utf8')

const SRC = {
  cs: read(P('server/src/communitySubmenu.js')),
  reply: read(P('server/src/replyCatalog.js')),
  gateway: read(P('server/src/qqGateway.js')),
}
const CS = require(P('server/src/communitySubmenu.js'))
const reply = require(P('server/src/replyCatalog.js'))

let pass = 0, fail = 0, mutations = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
function load(code, file) {
  const mod = { exports: {} }
  const req = (id) => (id.charAt(0) === '.') ? require(path.resolve(path.dirname(file), id)) : require(id)
  new Function('require', 'module', 'exports', '__filename', '__dirname', code)(
    req, mod, mod.exports, file, path.dirname(file))
  return mod.exports
}
function datas(kb) {
  if (!kb || !kb.content || !Array.isArray(kb.content.rows)) return []
  return kb.content.rows.flatMap(r => (r.buttons || []).map(b => (b.action && b.action.data) || b.data || ''))
}
function rowsOf(kb) { return (kb && kb.content && kb.content.rows) || [] }

// 用户截图（软件菜单视图）里二级卡片的排列，逐字抄录，不臆造
const VIEW_ORDER = [
  '二手交易', '便民服务', '同城互助', '同城伙伴', '同城公告', '同城外卖',
  '同城天气', '同城快递', '同城提醒', '同城积分', '同城评价', '定位系统',
  '管理员命令', '群管理', '使用说明'
]
const VIEW_DATAS = VIEW_ORDER.map(n => CS.NAME_TO_DATA[n])
// 机器人静态键盘的默认序（图2），逐字抄录
const DEFAULT_DATAS = [
  '定位系统', '便民服务', '天气查询', '二手交易', '同城伙伴', '邻里互助',
  '社区公告', '群管理', '积分系统', '服务评价', '快递追踪', '外卖订餐',
  '智能提醒', '管理员命令', '群聊类说明'
]
const ids = (names) => names.map(n => 'seed_menu_community_' + n)
const overrideOf = (names, key) => ({ order: { [key || 'menu_community']: ids(names) } })

/* ═════════ A. 真键盘真源 ═════════ */
section('A. 真键盘真源（运行时取 commandDefs 的 k，不是手写副本）')
const hit = reply.matchCommand('同城助手')
ok('A1 matchCommand 命中「同城助手」', !!hit && hit.name === '同城助手' && hit.module === 'community')
const base = hit && hit.keyboard
ok('A2 键盘是官方结构且 5 行 × 3 列 = 15 钮',
  !!base && !!base.content && rowsOf(base).length === 5 && datas(base).length === 15,
  { rows: rowsOf(base).length, n: datas(base).length })
ok('A3 默认 data 序列与机器人截图逐字一致', JSON.stringify(datas(base)) === JSON.stringify(DEFAULT_DATAS), datas(base))
ok('A4 原生按钮字段完整（id / click_limit / reply 不能被重排弄丢）',
  rowsOf(base)[0].buttons[0].id && rowsOf(base)[0].buttons[0].action &&
  rowsOf(base)[0].buttons[0].action.click_limit !== undefined)
ok('A5 图1 的 15 个二级卡片名全部能映射到真键盘 data',
  VIEW_ORDER.every(n => !!CS.NAME_TO_DATA[n]) &&
  VIEW_DATAS.every(d => DEFAULT_DATAS.indexOf(d) >= 0) &&
  new Set(VIEW_DATAS).size === 15, VIEW_DATAS)

/* ═════════ B. 无覆盖逐字回退 ═════════ */
section('B. 无覆盖 / 坏结构 → 原键盘逐字回退')
ok('B1 override=null → 返回同一对象', CS.project(base, null, null) === base)
ok('B2 override={} → 返回同一对象', CS.project(base, {}, []) === base)
ok('B3 order[module]=[] → 返回同一对象', CS.project(base, { order: { menu_community: [] } }, []) === base)
ok('B4 覆盖里只有别的模块 → 返回同一对象', CS.project(base, { order: { menu_garden: ids(['绑定']) } }, []) === base)
ok('B5 不认识的键盘结构 → 返回同一对象', CS.project({ foo: 1 }, overrideOf(VIEW_ORDER), []) !== null && CS.project({ foo: 1 }, overrideOf(VIEW_ORDER), []).foo === 1)
ok('B6 无覆盖时 JSON 与静态键盘完全相同', JSON.stringify(CS.project(base, null, [])) === JSON.stringify(base))

/* ═════════ C. 顺序同步（核心） ═════════ */
section('C. 软件里排好的位置 → 机器人按钮跟随')
const ordered = CS.project(base, overrideOf(VIEW_ORDER), [])
ok('C1 输出 15 钮 / 5 行 / 每行 3 列', datas(ordered).length === 15 && rowsOf(ordered).length === 5 && rowsOf(ordered).every(r => r.buttons.length === 3))
ok('C2 data 序列 = 图1 卡片顺序映射后的序列', JSON.stringify(datas(ordered)) === JSON.stringify(VIEW_DATAS), datas(ordered))
ok('C3 首位是「二手交易」而非静态默认的「定位系统」', datas(ordered)[0] === '二手交易', datas(ordered)[0])
ok('C4 按钮对象仍是原生（外观 / id / click_limit 逐字保留）',
  rowsOf(ordered)[0].buttons[0].id === 'btn_二手交易_4' ||
  (rowsOf(ordered)[0].buttons[0].render_data && rowsOf(ordered)[0].buttons[0].render_data.label.indexOf('二手') >= 0),
  rowsOf(ordered)[0].buttons[0].render_data && rowsOf(ordered)[0].buttons[0].render_data.label)
ok('C5 覆盖只给 3 个 id：前 3 按覆盖，其余按默认序补末尾，仍 15 钮', (() => {
  const three = ['二手交易', '群管理', '使用说明']
  const k = CS.project(base, overrideOf(three), [])
  const d = datas(k)
  return d.length === 15 && d.slice(0, 3).join('|') === '二手交易|群管理|群聊类说明' &&
    DEFAULT_DATAS.every(x => d.indexOf(x) >= 0)
})(), (() => { const k = CS.project(base, overrideOf(['二手交易', '群管理', '使用说明']), []); return datas(k) })())
ok('C6 覆盖含模块内 L3/L4 命令 id：只挑出能映射成按钮的，不塞爆键盘', (() => {
  const noisy = ids(['我的二手', '二手交易', '公告列表', '便民服务', '删除提醒'])
  const k = CS.project(base, { order: { menu_community: noisy } }, [])
  const d = datas(k)
  return d.length === 15 && d[0] === '二手交易' && d[1] === '便民服务'
})())
ok('C7 兼容历史模块键 community / 同城助手', (() => {
  for (const key of ['community', '同城助手']) {
    const d = datas(CS.project(base, overrideOf(VIEW_ORDER, key), []))
    if (d[0] !== '二手交易') return false
  }
  return true
})())

/* ═════════ D. 减少（删除·隐藏跟随） ═════════ */
section('D. 软件里隐藏 / 删除 → 机器人按钮移除')
const hidden = [
  { name: '同城互助', module: 'menu_community', enabled: false },
  { name: '二手交易', module: 'menu_community', enabled: false }
]
const reduced = CS.project(base, overrideOf(VIEW_ORDER), hidden)
ok('D1 隐藏的两项不再出现在键盘', datas(reduced).indexOf('邻里互助') < 0 && datas(reduced).indexOf('二手交易') < 0, datas(reduced))
ok('D2 其余 13 钮保留且顺序仍按覆盖', datas(reduced).length === 13 && datas(reduced)[0] === '便民服务', datas(reduced))
ok('D3 单独隐藏但不给顺序覆盖也能生效', (() => {
  const d = datas(CS.project(base, null, [{ name: '智能提醒', module: 'menu_community', enabled: false }]))
  return d.length === 14 && d.indexOf('智能提醒') < 0
})())
ok('D4 别模块的隐藏不影响同城键盘', (() => {
  const d = datas(CS.project(base, null, [{ name: '二手交易', module: 'menu_garden', enabled: false }]))
  return d.length === 15 && JSON.stringify(d) === JSON.stringify(DEFAULT_DATAS)
})())

/* ═════════ E. 增加（新增二级按钮跟随） ═════════ */
section('E. 软件里新增二级按钮 → 机器人按钮出现且遵守 15 钮上限')
const addedCustoms = [
  { id: 'cmd_carpool', name: '邻里拼车', module: 'menu_community', parent: '', enabled: true }
]
const withNew = ['二手交易', 'cmd_carpool', '便民服务'].concat(VIEW_ORDER.slice(2))
const addedKb = CS.project(base, { order: { menu_community: withNew } }, addedCustoms)
ok('E1 新按钮出现在覆盖指定的第 2 位', datas(addedKb)[1] === '邻里拼车', datas(addedKb).slice(0, 3))
ok('E2 新按钮是合法官方结构（label / data / action）', (() => {
  const b = rowsOf(addedKb)[0].buttons[1]
  return b && b.render_data && b.action && b.action.type === 2 && b.action.data === '邻里拼车' && b.render_data.label.indexOf('邻里拼车') >= 0
})())
ok('E3 总数被 15 钮上限截断、仍 5 行 3 列', datas(addedKb).length === 15 && rowsOf(addedKb).length === 5)
ok('E4 有 parent 的是卡片下的三级子按钮，不进二级主键盘', (() => {
  const cs = [{ id: 'cmd_sub', name: '我要卖', module: 'menu_community', parent: '二手交易', enabled: true }]
  const d = datas(CS.project(base, { order: { menu_community: withNew } }, cs))
  return d.indexOf('我要卖') < 0 && d.length === 15
})())
ok('E5 已存在的预置按钮写进 custom_commands 不会重复加一个', (() => {
  const cs = [{ id: 'cmd_dup', name: '二手交易', module: 'menu_community', parent: '', enabled: true }]
  const d = datas(CS.project(base, overrideOf(VIEW_ORDER), cs))
  return d.length === 15 && d.filter(x => x === '二手交易').length === 1
})())
ok('E6 新命令没写进覆盖序时按创建序补在末尾（不丢）', (() => {
  const d = datas(CS.project(base, overrideOf(VIEW_ORDER.slice(0, 3)), addedCustoms))
  return d.length === 15 && d.indexOf('邻里拼车') >= 0
})())

/* ═════════ F. id 解析 ═════════ */
section('F. 命令 id → 命令名（真跑 resolveNames）')
ok('F1 seed_menu_community_<name> 解析', CS.resolveNames(['seed_menu_community_二手交易'], {})[0] === '二手交易')
ok('F2 自定义 id 走 customMap', CS.resolveNames(['cmd_carpool'], { cmd_carpool: '邻里拼车' })[0] === '邻里拼车')
ok('F3 通用 seed_<module>_<name> 兜底', CS.resolveNames(['seed_menu_news_新闻榜'], {})[0] === '新闻榜')
ok('F4 裸命令名原样保留', CS.resolveNames(['群管理'], {})[0] === '群管理')
ok('F5 pickOrderedIds 只认本模块且要求非空数组', CS.pickOrderedIds(overrideOf(VIEW_ORDER)) &&
  CS.pickOrderedIds({ order: { menu_garden: ['x'] } }) === null &&
  CS.pickOrderedIds({ order: { menu_community: [] } }) === null)

/* ═════════ G. replyCatalog 经 db 真跑（隔离 / 异常回退） ═════════ */
section('G. replyCatalog.communityKeyboardForBot 经桩 db 真跑')
function makeDb(o) {
  const seen = []
  return {
    seen,
    collection(name) {
      if (name === 'bot_config') return {
        findOne: async (q) => {
          seen.push({ coll: name, q })
          if (o && o.botFail) throw new Error('bot_config down')
          return (o && o.override) || null
        }
      }
      if (name === 'custom_commands') return {
        find: (q) => ({
          toArray: async () => {
            seen.push({ coll: name, q })
            if (o && o.customFail) throw new Error('custom_commands down')
            return (o && o.customs) || []
          }
        })
      }
      return { findOne: async () => null, find: () => ({ toArray: async () => [] }) }
    }
  }
}
;(async () => {
  const db1 = makeDb({ override: Object.assign({ ownerUserId: 'u_demo', botAppId: 'bot_demo_1' }, overrideOf(VIEW_ORDER)) })
  const kb1 = await reply.communityKeyboardForBot(db1, { botAppId: 'bot_demo_1' }, base)
  ok('G1 经 db 读覆盖后顺序生效', JSON.stringify(datas(kb1)) === JSON.stringify(VIEW_DATAS), datas(kb1))
  ok('G2 查询带 botAppId 隔离', db1.seen.every(s => s.q && s.q.botAppId === 'bot_demo_1'))
  ok('G3 custom_commands 查询带 ownerUserId（同 bot 多管理员不串）',
    db1.seen.some(s => s.coll === 'custom_commands' && s.q.ownerUserId === 'u_demo'))
  const db2 = makeDb({ override: null, customs: [] })
  const kb2 = await reply.communityKeyboardForBot(db2, { botAppId: 'bot_demo_1' }, base)
  ok('G4 无覆盖文档 → 原键盘逐字回退', JSON.stringify(kb2) === JSON.stringify(base))
  const db3 = makeDb({ botFail: true })
  const kb3 = await reply.communityKeyboardForBot(db3, { botAppId: 'bot_demo_1' }, base)
  ok('G5 bot_config 故障 → 原键盘逐字回退（不把子菜单打空）', JSON.stringify(kb3) === JSON.stringify(base))
  const db4 = makeDb({ override: Object.assign({ botAppId: 'bot_demo_1' }, overrideOf(VIEW_ORDER)), customFail: true })
  const kb4 = await reply.communityKeyboardForBot(db4, { botAppId: 'bot_demo_1' }, base)
  ok('G6 custom_commands 故障 → 顺序仍生效、只降级增删', JSON.stringify(datas(kb4)) === JSON.stringify(VIEW_DATAS))
  const db5 = makeDb({ override: Object.assign({ botAppId: 'bot_demo_1' }, overrideOf(VIEW_ORDER)), customs: hidden })
  const kb5 = await reply.communityKeyboardForBot(db5, { botAppId: 'bot_demo_1' }, base)
  ok('G7 经 db 读到隐藏覆盖 → 按钮真移除', datas(kb5).length === 13 && datas(kb5).indexOf('邻里互助') < 0)
  ok('G8 baseKeyboard 为 null → 返回 null（调用方回退 toOfficial）', (await reply.communityKeyboardForBot(db1, { botAppId: 'x' }, null)) === null)

  /* ═════════ H. 接入契约 ═════════ */
  section('H. 接入契约（静态源码，锚点逐字唯一）')
  ok('H1 qqGateway 只在「同城助手」这条 L1 入口应用二级覆盖',
    SRC.gateway.indexOf("cmd.name === '同城助手'") >= 0 &&
    SRC.gateway.indexOf('replyCatalog.communityKeyboardForBot(db, catalogCtx, cmd.keyboard)') >= 0)
  ok('H2 一级菜单分支仍在、未被二级覆盖误伤',
    SRC.gateway.indexOf("cmd.name === '菜单' || cmd.name === '帮助'") >= 0 &&
    SRC.gateway.indexOf('replyCatalog.mainMenuKeyboardForBot(db, catalogCtx)') >= 0)
  ok('H3 异常有静态键盘兜底',
    SRC.gateway.indexOf('catch (e) { officialKeyboard = keyboardLib.toOfficial(cmd.keyboard) }') >= 0)
  ok('H4 replyCatalog 读的是同一份 command_order_override + custom_commands',
    SRC.reply.indexOf("type: 'command_order_override'") >= 0 &&
    SRC.reply.indexOf("db.collection('custom_commands').find(q).toArray()") >= 0 &&
    SRC.reply.indexOf('communityKeyboardForBot,') >= 0)
  ok('H5 上限 5×3=15 与 3 列排布写死在纯逻辑层',
    SRC.cs.indexOf('const MAX_BUTTONS = 15') >= 0 && SRC.cs.indexOf('const COLS = 3') >= 0)

  /* ═════════ I. 变异翻红（逐字替换后真跑到坏行为） ═════════ */
  section('I. 变异（逐字替换后真跑，必须翻红）')
  const CS_FILE = P('server/src/communitySubmenu.js')
  function mutate(from, to, label) {
    const code = replaceOnce(SRC.cs, from, to, label)
    return load(code, CS_FILE)
  }
  // M1 退回「静态键盘原样下发」：覆盖反序时首位又变成定位系统
  const m1 = mutate('for (const n of names) pushByData(NAME_TO_DATA[n] || n)', '/* M1 不按覆盖序 */', 'M1')
  ok('M1 不按覆盖序 → 顺序退回静态默认（翻红）', datas(m1.project(base, overrideOf(VIEW_ORDER), []))[0] === '定位系统')
  mutations++
  // M2 去掉隐藏过滤：删掉的按钮又冒出来
  const m2 = mutate("if (c.enabled === false) {\n      disabledData.add(NAME_TO_DATA[name] || name)\n      continue\n    }", "if (c.enabled === false) { /* M2 不隐藏 */ }", 'M2')
  ok('M2 不做隐藏过滤 → 隐藏项仍在键盘（翻红）', datas(m2.project(base, overrideOf(VIEW_ORDER), hidden)).indexOf('邻里互助') >= 0)
  mutations++
  // M3 去掉新增按钮：软件里加的新按钮不上机器人
  const m3 = mutate("added.push({ label: '🔹 ' + name, data: name })", '/* M3 不新增 */', 'M3')
  ok('M3 不生成新增按钮 → 新命令丢失（翻红）', datas(m3.project(base, { order: { menu_community: withNew } }, addedCustoms)).indexOf('邻里拼车') < 0)
  mutations++
  // M4 去掉 15 钮上限：QQ 官方 5×3 会被撑爆
  const m4 = mutate('return toOfficial(out.slice(0, MAX_BUTTONS))', 'return toOfficial(out)', 'M4')
  ok('M4 取消 15 钮上限 → 出现第 16 钮 / 第 6 行（翻红）', datas(m4.project(base, { order: { menu_community: withNew } }, addedCustoms)).length > 15)
  mutations++
  // M5 别名表失效：图1 卡片名映射不到真 data，首位不是二手交易
  const m5 = mutate("'二手交易': '二手交易'", "'二手交易': 'UNMAPPED_M5'", 'M5')
  ok('M5 别名映射被拆 → 覆盖首位落不到真按钮（翻红）', datas(m5.project(base, overrideOf(VIEW_ORDER), []))[0] !== '二手交易')
  mutations++
  // M6 模块范围失守：别模块的自定义命令被塞进同城键盘
  const m6 = mutate('if (MODULE_KEYS.indexOf(mod) < 0) continue      // 只认本模块的命令，别把别处命令塞进同城菜单', '/* M6 不判模块 */', 'M6')
  const m6Order = ['二手交易', 'cmd_x', '便民服务'].concat(VIEW_ORDER.slice(2))
  const m6Cs = [{ id: 'cmd_x', name: '花园浇水', module: 'menu_garden', parent: '', enabled: true }]
  ok('M6 不判模块 → 别模块命令混进同城键盘（翻红）',
    datas(m6.project(base, { order: { menu_community: m6Order } }, m6Cs)).indexOf('花园浇水') >= 0)
  ok('M6b 正常实现（未变异）确实拦住了别模块命令',
    datas(CS.project(base, { order: { menu_community: m6Order } }, m6Cs)).indexOf('花园浇水') < 0)
  mutations++
  ok('I7 全部变异都真跑且翻红', mutations === 6 && bad.filter(x => /^M[1-6]/.test(x)).length === 0, { mutations })

  console.log('\n=== 变异组：' + mutations + ' ===')
  console.log('\n' + (fail ? '❌ 存在失败 —— ' + fail + ' 项：' + bad.join(' / ') : '✅ 全部通过 —— ' + pass + ' 通过 / 0 失败'))
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫异常：', e); process.exit(1) })
