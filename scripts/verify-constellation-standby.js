'use strict'
/**
 * 星座一级按钮「备用组件（standby）」守卫（真跑 + 变异翻红）
 * ─────────────────────────────────────────────────────────────────────────
 * 需求（用户最新）：为星座功能生成一个一级按钮，作为备用组件保留；
 * 支持随时启用并替换现有的任意一级按钮，且替换过程不影响其它功能；可回退。
 *
 * 实现落点：双区模板库（user-template 路径，与 #426 同源）。
 *   · server/src/data/constellationModule.js —— 星座备用组件定义（id/图标/二级条目）。
 *   · command/list_module_templates —— 幂等播种 menu_constellation 备用模板。
 *   · command/template_activate —— 激活：建 bot_modules + custom_commands（含 data 触发串）+ 进 moduleOrder。
 *   · command/template_bank —— 收回：删 bot_modules/custom_commands，重存为备用模板。
 *   · command/reorder_modules —— 替换任意一级按钮的位置（排序覆盖）。
 *
 * 校验：
 *   A. 后端真跑（mock coll）：播种 → 启用 → 替换位置 → 收回 → 删除后重生；
 *      且全程不改动其它内置模块状态、不污染其它 bot_modules（非破坏性 / 可回退）。
 *   D. 变异翻红：① 播种被关 → 模板库不再出现 menu_constellation；
 *      ② 激活不写 moduleOrder → 模块不进入一级按钮序（翻红）。
 *
 * 运行：node scripts/verify-constellation-standby.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const CMDS_JS = fs.readFileSync(path.join(ROOT, 'server/src/actions/commands.js'), 'utf8')
const CONST_JS = fs.readFileSync(path.join(ROOT, 'server/src/data/constellationModule.js'), 'utf8')
const REPLY_JS = fs.readFileSync(path.join(ROOT, 'server/src/replyCatalog.js'), 'utf8')

let pass = 0, fail = 0, mutations = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// ───────────────────────── mock coll ─────────────────────────
function matchDoc(d, q) {
  if (!q || typeof q !== 'object') return true
  for (const k in q) {
    if (Object.prototype.hasOwnProperty.call(q, k)) {
      if (String(d[k]) !== String(q[k])) return false
    }
  }
  return true
}
function makeStore() {
  const data = {}
  const col = (name) => {
    if (!data[name]) data[name] = []
    const arr = data[name]
    return {
      insertOne(doc) { const d = Object.assign({ _id: 'id' + Math.random().toString(36).slice(2) }, doc); arr.push(d); return { insertedId: d._id } },
      findOne(q) { return arr.find(d => matchDoc(d, q)) || null },
      find(q) { const r = arr.filter(d => matchDoc(d, q)); return { toArray: () => r.map(x => x) } },
      updateOne(q, upd, opts) {
        const idx = arr.findIndex(d => matchDoc(d, q))
        if (idx < 0) { if (opts && opts.upsert) { arr.push(Object.assign({}, q, (upd && upd.$set) || {})); return { matchedCount: 0, modifiedCount: 0 } } return { matchedCount: 0, modifiedCount: 0 } }
        if (upd && upd.$set) Object.assign(arr[idx], upd.$set)
        return { matchedCount: 1, modifiedCount: 1 }
      },
      updateMany(q, upd) { let n = 0; for (const d of arr) if (matchDoc(d, q)) { if (upd && upd.$set) Object.assign(d, upd.$set); n++ } return { matchedCount: n, modifiedCount: n } },
      deleteOne(q) { const i = arr.findIndex(d => matchDoc(d, q)); if (i >= 0) { arr.splice(i, 1); return { deletedCount: 1 } } return { deletedCount: 0 } },
      deleteMany(q) { const b = arr.length; for (let i = arr.length - 1; i >= 0; i--) if (matchDoc(arr[i], q)) arr.splice(i, 1); return { deletedCount: b - arr.length } }
    }
  }
  return { col, data }
}
function loadCmds(src, overrides) {
  const handlers = {}
  const baseDir = path.join(ROOT, 'server/src/actions')
  const req = (id) => {
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id]
    return (id.charAt(0) === '.') ? require(path.resolve(baseDir, id)) : require(id)
  }
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', src)(
    req, mod, mod.exports, path.join(baseDir, 'commands.js'), baseDir)
  mod.exports.regAll((name, fn) => { handlers[name] = fn })
  return { handlers }
}
// 把变异后的 constellationModule / replyCatalog 源码编译成模块，供变异翻红真跑。
// 只拦截被变异的相对 id，其余依赖一律走真实 require，避免「假绿」。
function compileConstellation(src) {
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', src)(require, mod, mod.exports)
  return mod.exports
}
function compileReply(src, constOverride) {
  const baseDir = path.join(ROOT, 'server/src')
  const req = (id) => {
    if (id === './data/constellationModule' && constOverride) return constOverride
    return (id.charAt(0) === '.') ? require(path.resolve(baseDir, id)) : require(id)
  }
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', src)(
    req, mod, mod.exports, path.join(baseDir, 'replyCatalog.js'), baseDir)
  return mod.exports
}
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

// ───────────────────────── A. 后端真跑 ─────────────────────────
async function runA() {
  section('A. 后端真跑（mock coll）：播种 → 启用 → 替换 → 收回 → 重生')
  const store = makeStore()
  const { handlers } = loadCmds(CMDS_JS)
  const user = { uid: 'u1', botAppId: 'bot1' }
  const coll = store.col
  const call = async (action, payload) => handlers[action]({ payload, user, coll })

  // 0) 先造一个「已启用」的内置模块作对照，验证启用/收回星座不影响它
  await call('command/module_toggle', { module: 'menu_lunar', enabled: true })
  const baseList = await call('command/list', {})
  const lunarBefore = baseList.data.moduleEnabled && baseList.data.moduleEnabled['menu_lunar']

  // 1) 模板库默认即含 menu_constellation 备用组件（播种生效）
  const lt0 = await call('command/list_module_templates', {})
  ok('模板库含 menu_constellation 备用组件', !!(lt0.data.userTemplates || []).some(t => t.id === 'menu_constellation'), lt0.data.userTemplates)
  ok('备用组件来源标记为 standby', !!(lt0.data.userTemplates || []).some(t => t.id === 'menu_constellation' && t.sourceId === 'menu_constellation'), lt0.data.userTemplates)

  // 2) 启用（activate）：成为一级按钮
  const act = await call('command/template_activate', { id: 'menu_constellation' })
  ok('template_activate 成功', act && act.ok, act)
  ok('启用后 bot_modules 出现 menu_constellation（enabled）',
    store.data['bot_modules'].some(m => m.id === 'menu_constellation' && m.enabled === true), store.data['bot_modules'])
  ok('启用后其二级命令进入 custom_commands',
    store.data['custom_commands'].some(c => c.module === 'menu_constellation' && c.name === '星座运势') &&
    store.data['custom_commands'].some(c => c.module === 'menu_constellation' && c.name === '星座配对'), store.data['custom_commands'])
  ok('二级命令携带点击触发 data（运势=选择页 / 配对=两步选择页）+ 各自 12 星座键盘',
    (() => {
      const c1 = store.data['custom_commands'].find(c => c.module === 'menu_constellation' && c.name === '星座运势')
      const c2 = store.data['custom_commands'].find(c => c.module === 'menu_constellation' && c.name === '星座配对')
      // 12 星座选择键盘：4 行 × 3 列，data 逐个等于星座名（点击 → 插件自由文本认领）
      const kbOk = c1 && Array.isArray(c1.keyboard) && c1.keyboard.length === 4 &&
        c1.keyboard.every(row => Array.isArray(row) && row.length === 3 &&
          row.every(b => b && b.data === b.label))
      const signs = ['白羊座', '金牛座', '双子座', '巨蟹座', '狮子座', '处女座', '天秤座', '天蝎座', '射手座', '摩羯座', '水瓶座', '双鱼座']
      const allSigns = kbOk && c1.keyboard.every(row => row.every(b => signs.indexOf(b.label) >= 0))
      // 配对第一步：按钮 data 必须带内部协议前缀（点两次自由组合，不再锁死固定组合）
      const pairKbOk = c2 && Array.isArray(c2.keyboard) && c2.keyboard.length === 4 &&
        c2.keyboard.every(row => Array.isArray(row) && row.length === 3 &&
          row.every(b => b && signs.indexOf(b.label) >= 0 && b.data === '配对星座1 ' + b.label))
      return c1 && c1.data === '星座运势' && kbOk && allSigns &&
        c2 && c2.data === '星座配对' && pairKbOk
    })(), store.data['custom_commands'])
  const ocRow = store.data['bot_config'].find(d => d.type === 'command_order_override')
  const osAct = (ocRow && ocRow.moduleOrder) || []
  ok('启用后 menu_constellation 进入 moduleOrder', osAct.indexOf('menu_constellation') >= 0, osAct)

  // 2.5) 端到端：点「星座运势」→ 链路①四级模板链命中同名 custom_command → 卡片 + 12 星座键盘
  {
    const rc = require('../server/src/replyCatalog')
    const kbLib = require('../server/src/keyboard')
    const db = { collection: (n) => coll(n) }
    const tpl = await rc.lookupTemplate(db, '星座运势', { botAppId: 'bot1' })
    ok('lookupTemplate 命中「星座运势」选择页', !!(tpl && tpl.content && tpl.keyboard), tpl && tpl._source)
    const off = kbLib.toOfficial(tpl.keyboard)
    const rows = off && off.content && Array.isArray(off.content.rows) ? off.content.rows : []
    const btns = rows.reduce((n, r) => n + ((r.buttons || []).length), 0)
    ok('选择键盘 12 钮、4 行 × 3 列（符合 QQ 5×3 上限）', rows.length === 4 && btns === 12, { rows: rows.length, btns })
    const datas = rows.reduce((a, r) => a.concat((r.buttons || []).map(b => b.action && b.action.data)), [])
    ok('每个星座按钮 data = 星座名（插件自由文本认领）',
      ['白羊座', '巨蟹座', '射手座', '双鱼座'].every(s => datas.indexOf(s) >= 0), datas)
    const pair = await rc.lookupTemplate(db, '白羊座 配 金牛座', { botAppId: 'bot1' })
    ok('配对触发串不被选择页劫持（custom_commands 无同名行 → 链路后续照常）', pair === null || (pair && pair.content), pair && pair._source)
  }

  // 3) 替换任意一级按钮：把它排到最前（reorder_modules 覆盖）
  const reordered = ['menu_constellation', 'menu_lunar']
  const ro = await call('command/reorder_modules', { order: reordered })
  ok('reorder_modules 成功', ro && ro.ok, ro)
  const osAfter = (store.data['bot_config'].find(d => d.type === 'command_order_override') || {}).moduleOrder || []
  ok('重排后 menu_constellation 位于一级按钮序首位', osAfter[0] === 'menu_constellation', osAfter)

  // 4) 非破坏性 / 可回退：对照内置模块状态未被改动
  const listAfter = await call('command/list', {})
  const lunarAfter = listAfter.data.moduleEnabled && listAfter.data.moduleEnabled['menu_lunar']
  ok('启用/重排星座未改动其它内置模块状态（menu_lunar 仍启用）', lunarBefore === true && lunarAfter === true, { lunarBefore, lunarAfter })
  // 模板库在启用后不再重复出现 menu_constellation（已被消费）
  const ltAct = await call('command/list_module_templates', {})
  ok('启用后模板库不再含 menu_constellation（已消费，无重复）', !(ltAct.data.userTemplates || []).some(t => t.sourceId === 'menu_constellation'), ltAct.data.userTemplates)

  // 5) 收回（bank）：回到备用组件
  const bk = await call('command/template_bank', { id: 'menu_constellation' })
  ok('template_bank 成功', bk && bk.ok, bk)
  ok('收回后 bot_modules 删除 menu_constellation', !store.data['bot_modules'].some(m => m.id === 'menu_constellation'), store.data['bot_modules'])
  ok('收回后 custom_commands 清空该模块命令', !store.data['custom_commands'].some(c => c.module === 'menu_constellation'), store.data['custom_commands'])
  const osBk = (store.data['bot_config'].find(d => d.type === 'command_order_override') || {}).moduleOrder || []
  ok('收回后 moduleOrder 不再含 menu_constellation', osBk.indexOf('menu_constellation') < 0, osBk)
  // 收回后模板库重新出现一个 menu_constellation 备用（sourceId 唯一，不重复）
  const ltBk = await call('command/list_module_templates', {})
  const bkTemplates = (ltBk.data.userTemplates || []).filter(t => t.sourceId === 'menu_constellation')
  ok('收回后模板库重新出现 menu_constellation 备用（单一，不重复）', bkTemplates.length === 1, bkTemplates.map(t => t.id))

  // 6) 删除后再重生：template_delete 后 list 再次播种
  const delId = bkTemplates[0].id
  const del = await call('command/template_delete', { id: delId })
  ok('template_delete 成功', del && del.ok, del)
  const ltRe = await call('command/list_module_templates', {})
  ok('删除后原模板 id 已移除、menu_constellation 备用自动重生（单一不重复）',
    !(ltRe.data.userTemplates || []).some(t => t.id === delId) &&
    (ltRe.data.userTemplates || []).some(t => t.id === 'menu_constellation'),
    ltRe.data.userTemplates)
}

// ───────── B. 真实库半生成态复现（2026-11-13 用户截图：星座助手 0 个按钮 · 0 条系统命令）─────────
// 复现：bot_modules / moduleOrder 已有 menu_constellation，但 custom_commands 该模块 0 行。
// 修复前备用模板播种被 activeMod/inOrder 挡住、template_activate 又没走过 ⇒ 永不生成。
// 校验：command/list 幂等补齐 → 前端计数变 2 个按钮 → QQ 主菜单/子菜单/12 星座键盘/插件认领全通。
function tsPure(names) {
  const ts = require(path.join(ROOT, 'desktop/node_modules/typescript'))
  const src = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx'), 'utf8')
  const sf = ts.createSourceFile('c.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let code = ''
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && names.indexOf(st.name.text) >= 0) {
      code += ts.transpileModule(st.getText(sf), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText + '\n'
    }
  }
  return new Function(code + '\nreturn {' + names.join(',') + '}')()
}
// 从 Commands.page.tsx 的 Page({...}) 里提取方法体真跑：验证前端能把 keyboard 解析成
// 一排排可显示的按钮（用户截图「再往下的按钮排列没有显示」的直接判据）。
function tsCtxMethod(name, injected) {
  const ts = require(path.join(ROOT, 'desktop/node_modules/typescript'))
  const src = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx'), 'utf8')
  const sf = ts.createSourceFile('c.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let found = null
  const walk = (n) => {
    if (!found && ts.isMethodDeclaration(n) && n.name && n.name.getText(sf) === name) { found = n; return }
    ts.forEachChild(n, walk)
  }
  walk(sf)
  if (!found || !found.body) throw new Error('前端方法未找到: ' + name)
  const out = ts.transpileModule('function __method(kbJson) ' + found.body.getText(sf),
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
  const keys = Object.keys(injected || {})
  return new Function(...keys, out + '\nreturn __method')(...keys.map(k => injected[k]))
}
// 把 makeStore 的 coll(name) 适配成 replyCatalog / pluginMessage 需要的 db.collection(name)
function asDb(coll) { return { collection: (n) => coll(n) } }

// 离线桩：真 runtime + 真插件目录 + 假库 + 桩 http，全程零公网请求
const G_KEY = 'GUARD_FAKE_APPKEY'
const G_LOREM = '整体运势顺畅，思维敏捷，适合处理创新事务。'.repeat(4)
function gPeriod() {
  return { summary_star: 4, love_star: 3, money_star: 4, work_star: 5, grxz: '水瓶座', lucky_num: '98',
    lucky_time: '22:00', lucky_direction: '正东方', lucky_color: '海蓝色', day_notice: '思维活跃。',
    general_txt: G_LOREM, love_txt: G_LOREM, work_txt: G_LOREM, money_txt: G_LOREM, time: '20260911' }
}
function gHoroscopeBody() {
  return { star: 'baiyang', ret_code: 0, day: gPeriod(), tomorrow: gPeriod(), week: gPeriod(), month: gPeriod(),
    year: { general_index: '82分', love_index: '79分', money_index: '78分', work_index: '84分',
      oneword: '落地之年', general_txt: G_LOREM, love_txt: G_LOREM, work_txt: G_LOREM,
      money_txt: G_LOREM, health_txt: G_LOREM, time: '2026' } }
}
function gPairBody() {
  return { ret_code: '0', remark: '查询成功', proportion: '54:46', love: '3', married: '2', affection: '2',
    friendship: '2', lqxy: '3', forever: '1', match: '70分', predestination: '缘分解析', suggest: '恋爱建议',
    info: '其它建议', match_case: '配对示例', attention: '注意事项', review: '还蛮不错的一对',
    grxz1: '白羊座', grxz2: '金牛座', gender1: '男', gender2: '女', star1: 'baiyang', star2: 'jinniu' }
}
function makeHttp() {
  const calls = []
  return { calls, requestJson: async (spec) => {
    calls.push(spec)
    const body = String(spec.path) === '/872-2' ? gPairBody() : gHoroscopeBody()
    return { ok: true, data: { showapi_res_code: 0, showapi_res_error: '', showapi_res_id: 'gid', showapi_res_body: body },
      statusCode: 200, bytes: 100, ms: 12 }
  } }
}

// 构造与生产库一致的半生成态（一级按钮已建、二级命令 0 行、其它模块有既有行）
async function halfState() {
  const store = makeStore()
  const { handlers } = loadCmds(CMDS_JS)
  const user = { uid: 'u1', botAppId: 'bot1' }
  const coll = store.col
  const S = { ownerUserId: 'u1', botAppId: 'bot1' }
  await coll('bot_modules').insertOne({ ...S, id: 'menu_constellation', name: '星座助手', icon: '🔮', enabled: true, desc: '十二星座运势与配对查询' })
  await coll('bot_config').insertOne({ ...S, type: 'command_order_override', moduleOrder: ['menu_garden', 'menu_constellation'], order: {}, disabledModules: [] })
  await coll('custom_commands').insertOne({ ...S, id: 'cc_other', module: 'menu_number', name: '内容类说明', label: '内容类说明', reply: '原有回复不可改', enabled: false })
  return { store, handlers, user, coll, S, call: async (a, p) => handlers[a]({ payload: p || {}, user, coll }) }
}

async function runB() {
  section('B. 真实库半生成态：一级按钮已建 / 二级命令 0 行 → 自愈补齐 + 入口功能全通')
  const { store, coll, S, call } = await halfState()
  const sid = 'menu_constellation'

  const before = await coll('custom_commands').find({ ...S, module: sid }).toArray()
  ok('B1 复现：修复前星座模块二级命令 0 行（截图「0 个按钮 · 0 条系统命令」）', before.length === 0, before)
  const lt0 = await call('command/list_module_templates', {})
  ok('B2 复现：备用模板播种被 activeMod/inOrder 挡住（模板库无星座备用）',
    !(lt0.data.userTemplates || []).some(t => t.sourceId === sid), lt0.data.userTemplates)

  const list = await call('command/list', {})
  const mod = (list.data.modules || []).find(m => m.id === sid)
  ok('B3 一级按钮下方出现 2 个二级按钮', !!(mod && mod.commands.length === 2),
    mod && mod.commands.map(c => c.name))
  ok('B4 两条名称 = 星座运势 / 星座配对',
    !!mod && JSON.stringify(mod.commands.map(c => c.name)) === JSON.stringify(['星座运势', '星座配对']),
    mod && mod.commands.map(c => c.name))
  // 前端计数真跑：AST 提取 isMenuButton / isSysCmd，确认视图会算成「2 个按钮 · 0 条系统命令」
  const F = tsPure(['isMenuButton', 'isSysCmd'])
  const btnCount = mod ? mod.commands.filter(c => F.isMenuButton(c)).length : -1
  const sysCount = mod ? mod.commands.filter(c => F.isSysCmd(c)).length : -1
  ok('B5 前端计数真跑 = 2 个按钮 · 0 条系统命令', btnCount === 2 && sysCount === 0, { btnCount, sysCount })

  const rows = await coll('custom_commands').find({ ...S, module: sid }).toArray()
  const luck = rows.find(c => c.name === '星座运势')
  const pair = rows.find(c => c.name === '星座配对')
  ok('B6 库内落 2 行，data 触发串正确（运势=星座运势 / 配对=星座配对 两步选择页）',
    !!luck && !!pair && luck.data === '星座运势' && pair.data === '星座配对',
    rows.map(c => ({ name: c.name, data: c.data })))
  ok('B7 星座运势带 12 星座选择键盘（4 行 × 3 列，符合 QQ 5×3 上限）',
    !!luck && Array.isArray(luck.keyboard) && luck.keyboard.length === 4 &&
    luck.keyboard.every(r => Array.isArray(r) && r.length === 3 && r.every(b => b && b.data === b.label)),
    luck && luck.keyboard)
  ok('B7b 星座配对带第一步 12 星座键盘（4×3，data 带「配对星座1 」前缀，不锁死固定组合）',
    !!pair && Array.isArray(pair.keyboard) && pair.keyboard.length === 4 &&
    pair.keyboard.every(r => Array.isArray(r) && r.length === 3 &&
      r.every(b => b && b.data === '配对星座1 ' + b.label)),
    pair && pair.keyboard)
  ok('B8 两条 enabled=true / builtin=false / parent 为空（直属一级按钮）',
    !!luck && !!pair && luck.enabled === true && pair.enabled === true &&
    luck.builtin === false && pair.builtin === false && luck.parent === '' && pair.parent === '', rows)
  ok('B9 已写补齐标记（按 ownerUserId+botAppId 隔离）',
    (await coll('bot_config').find({ ...S, type: 'constellation_children_seeded' }).toArray()).length === 1)

  // 幂等 + 不复活 + 其它模块零影响
  await call('command/list', {})
  const rows2 = await coll('custom_commands').find({ ...S, module: sid }).toArray()
  ok('B10 二次读取幂等（不重复插入）', rows2.length === 2 &&
    (await coll('bot_config').find({ ...S, type: 'constellation_children_seeded' }).toArray()).length === 1, rows2.length)
  // 用户删空后自愈补种：用独立库，避免污染下面 QQ 端到端链路仍需的 2 行
  // 新契约（2026-11-14）：标记在但命令缺失＝历史数据腐化，ensureChildren 非破坏式补种缺失行，
  // 模块不再因「0 命令」被桌面端 applyFilter 过滤掉而消失。绝不删除既有数据、不清标记。
  {
    const h = await halfState()
    await h.call('command/list', {})
    await h.coll('custom_commands').deleteMany({ ...h.S, module: sid })
    await h.call('command/list', {})
    ok('B11 用户删空后自愈补种（标记在但命令缺失 → 补齐回 2 行，一级模块不再消失）',
      (await h.coll('custom_commands').find({ ...h.S, module: sid }).toArray()).length === 2)
  }
  const other = await coll('custom_commands').findOne({ ...S, id: 'cc_other' })
  ok('B12 其它模块既有行零改动（保持其他菜单不变）',
    !!other && other.reply === '原有回复不可改' && other.enabled === false, other)
  const otherMods = (list.data.modules || []).filter(m => m.id !== sid)
  ok('B13 其它 15 个内置一级模块仍完整返回', otherMods.length >= 15, otherMods.length)

  // 用户已自行建过该模块二级命令时：只落标记，绝不覆盖
  {
    const st = makeStore()
    const { handlers } = loadCmds(CMDS_JS)
    const user = { uid: 'u1', botAppId: 'bot1' }
    const s = { ownerUserId: 'u1', botAppId: 'bot1' }
    await st.col('bot_modules').insertOne({ ...s, id: sid, name: '星座助手', enabled: true })
    await st.col('custom_commands').insertOne({ ...s, id: 'mine', module: sid, name: '我的自定义', reply: '用户原文案', enabled: true })
    await handlers['command/list']({ payload: {}, user, coll: st.col })
    const mine = (await st.col('custom_commands').find({ ...s, module: sid }).toArray())
    ok('B14 用户已有二级命令 → 零写入、原文案不被覆盖',
      mine.length === 1 && mine[0].reply === '用户原文案', mine)
  }
  // 模块未激活（收回模板库 / 停用）→ 绝不补
  {
    const st = makeStore()
    const { handlers } = loadCmds(CMDS_JS)
    await st.col('bot_config').insertOne({ ownerUserId: 'u1', botAppId: 'bot1', type: 'command_order_override', moduleOrder: [sid] })
    await handlers['command/list']({ payload: {}, user: { uid: 'u1', botAppId: 'bot1' }, coll: st.col })
    ok('B15 仅 moduleOrder 有、bot_modules 未激活 → 零写入',
      (await st.col('custom_commands').find({ ownerUserId: 'u1', botAppId: 'bot1', module: sid }).toArray()).length === 0)
  }

  // ── QQ 端到端：主菜单 → 一级按钮 → 子菜单 → 12 星座键盘 → 两个插件真查询 ──
  section('B-QQ. 端到端入口与功能（真 replyCatalog + 真插件 + 桩 http，零公网）')
  const rc = require(path.join(ROOT, 'server/src/replyCatalog'))
  const kbLib = require(path.join(ROOT, 'server/src/keyboard'))
  const db = asDb(coll)
  const ctx = { botAppId: 'bot1' }
  const main = await rc.mainMenuKeyboardForBot(db, ctx)
  const mainLabels = ((main && main.content && main.content.rows) || []).reduce((a, r) =>
    a.concat((r.buttons || []).map(b => String((b.render_data && b.render_data.label) || ''))), [])
  ok('B16 QQ 主菜单含「星座助手」一级按钮', mainLabels.some(x => x.indexOf('星座助手') >= 0), mainLabels)
  const um = await rc.userModuleMenuForBot(db, ctx, '星座助手')
  ok('B17 点一级按钮出子菜单（星座运势 / 星座配对）',
    !!(um && um.keyboard && um.keyboard.content), um && um.name)
  const umDatas = um ? ((um.keyboard.content.rows || []).reduce((a, r) =>
    a.concat((r.buttons || []).map(b => b.action && b.action.data)), [])) : []
  ok('B18 子菜单按钮 data = 星座运势 / 星座配对（均为选择页触发串）',
    umDatas.indexOf('星座运势') >= 0 && umDatas.indexOf('星座配对') >= 0, umDatas)
  const tpl = await rc.lookupTemplate(db, '星座运势', ctx)
  const off = tpl ? kbLib.toOfficial(tpl.keyboard) : null
  const signRows = (off && off.content && off.content.rows) || []
  const signBtns = signRows.reduce((n, r) => n + ((r.buttons || []).length), 0)
  ok('B19 点「星座运势」出选择页 + 12 星座键盘（4×3）', signRows.length === 4 && signBtns === 12,
    { rows: signRows.length, btns: signBtns })
  const signDatas = signRows.reduce((a, r) => a.concat((r.buttons || []).map(b => b.action && b.action.data)), [])
  ok('B20 每个星座按钮 data = 星座名（点击由插件自由文本认领）',
    ['白羊座', '巨蟹座', '射手座', '双鱼座'].every(x => signDatas.indexOf(x) >= 0), signDatas)

  const H = require(path.join(ROOT, 'server/plugins/horoscope-showapi/index.js'))
  const P = require(path.join(ROOT, 'server/plugins/horoscope-pairing-showapi/index.js'))
  ok('B21 两插件认领互斥（单星座→运势 / 双星座→配对 / 选择页词不抢）',
    H.claim('白羊座') === true && P.claim('白羊座') === false &&
    P.claim('白羊座 配 金牛座') === true && H.claim('白羊座 配 金牛座') === false &&
    H.claim('星座运势') === false && P.claim('星座运势') === false)

  await coll('bot_config').insertOne({ ...S, type: 'plugin_runtime_state', disabled: {} })
  const BRIDGE = require(path.join(ROOT, 'server/src/pluginMessage'))
  const pctx = { botAppId: 'bot1', ownerUserId: 'u1', isC2C: true, openid: 'OPENID' }
  const http1 = makeHttp()
  const r1 = await BRIDGE.resolve(db, '白羊座', pctx, { http: http1, credentialFor: async () => G_KEY })
  // 2026-11-15 守卫口径同步：星座周期键盘早已从「扁平 5 钮」改成 QQ 内联键盘
  // 行数组 [3,2]，续6 又加了独立末行「🔮 星座运势」返回选星座按钮 ⇒ [3,2,1]。
  // 返回扁平数组会被 keyboard.js 当成空行、QQ 一颗按钮都不显示
  // （周期按钮不显示就是这么修好的），所以断言必须是「3 行 6 钮、每行是按钮数组」。
  // 这里是守卫滞后导致的假红，不是功能回归。
  const kb1 = Array.isArray(r1.keyboard) ? r1.keyboard : []
  const kb1Btns = kb1.reduce((a, row) => a + (Array.isArray(row) ? row.length : 0), 0)
  ok('B22 星座名真查询由 horoscope-showapi 认领（今日运势 + 娱乐声明 + 872-1 + 周期切换键盘 + 返回选星座）',
    r1.claimed === true && r1.source === 'plugin:horoscope-showapi' &&
    http1.calls.every(c => c.path === '/872-1') &&
    r1.content.indexOf('今日运势') >= 0 && r1.content.indexOf('本年度运势') < 0 &&
    r1.content.indexOf('仅供娱乐参考') >= 0 &&
    kb1.length === 3 && kb1.every(r => Array.isArray(r)) && kb1Btns === 7,
    { source: r1.source, calls: http1.calls.map(c => c.path),
      rows: kb1.length, buttons: kb1Btns, keyboard: r1.keyboard })
  const KB1 = require(path.join(ROOT, 'server/src/keyboard'))
  const v1 = KB1.validate(KB1.toOfficial(r1.keyboard))
  ok('B22b 结果页键盘转官方结构后校验通过（3 行 7 钮，锁死行数组契约）',
    v1.ok === true && v1.rows === 3 && v1.buttons === 7, v1)
  // 闭环：末行两颗返回钮——'星座运势' 回 B19 的 12 星座选择页、'星座配对' 进配对第一步；
  // 两个星座插件都不抢这两个口令 ⇒ 静态命令层 lookupTemplate 命中。
  const back1 = kb1.reduce((a, row) => a.concat(Array.isArray(row) ? row : []), [])
    .filter(b => b && b.data === '星座运势' && b.label === '🔮 星座运势')
  const pairBack = kb1[2].filter(b => b && b.data === '星座配对' && b.label.indexOf('星座配对') >= 0)
  ok('B22c 结果页末行返回钮 data 精确（换星座 / 去配对两步），点它命中的正是 B19 的选择页与配对首步',
    back1.length === 1 && pairBack.length === 1 &&
    Array.isArray(kb1[2]) && kb1[2].length === 2 &&
    signRows.length === 4 && signBtns === 12 &&
    H.claim('星座运势') === false && P.claim('星座运势') === false &&
    H.claim('星座配对') === false && P.claim('星座配对') === false,
    { back: back1, pair: pairBack, rows: signRows.length, btns: signBtns })
  const http2 = makeHttp()
  const r2 = await BRIDGE.resolve(db, '白羊座 配 金牛座', pctx, { http: http2, credentialFor: async () => G_KEY })
  ok('B23 配对串真查询由 horoscope-pairing-showapi 认领（872-2 + 配对指数）',
    r2.claimed === true && r2.source === 'plugin:horoscope-pairing-showapi' &&
    http2.calls.some(c => c.path === '/872-2') && r2.content.indexOf('综合配对指数') >= 0,
    { source: r2.source, calls: http2.calls.map(c => c.path) })
  ok('B24 桩 http 全程零公网请求（所有请求都在本地桩内闭环）',
    http1.calls.length > 0 && http2.calls.length > 0)
}

// ───── C. 星座配对两步选择（用户截图：配对卡片下方无按钮 + 固定组合被写死）─────
async function runC() {
  section('C. 星座配对两步选择：按钮排列显示 / 点两次自由组合 / 真查询')
  const C = require(path.join(ROOT, 'server/src/data/constellationModule'))
  const rc = require(path.join(ROOT, 'server/src/replyCatalog'))
  const kbLib = require(path.join(ROOT, 'server/src/keyboard'))
  const H = require(path.join(ROOT, 'server/plugins/horoscope-showapi/index.js'))
  const P = require(path.join(ROOT, 'server/plugins/horoscope-pairing-showapi/index.js'))
  const BRIDGE = require(path.join(ROOT, 'server/src/pluginMessage'))
  const signs = C.SIGNS
  const sid = C.STANDBY_ID
  const pairSpec = C.spec.commands.find(c => c.name === '星座配对')

  // C1~C3 唯一真源契约
  ok('C1 配对命令 data 不再是写死的固定组合，改为「星座配对」选择页入口',
    !!pairSpec && pairSpec.data === '星座配对' && pairSpec.data.indexOf('配 ') < 0, pairSpec && pairSpec.data)
  ok('C2 配对命令带第一步 12 星座键盘（4 行 × 3 列）',
    !!pairSpec && Array.isArray(pairSpec.keyboard) && pairSpec.keyboard.length === 4 &&
    pairSpec.keyboard.every(r => Array.isArray(r) && r.length === 3))
  ok('C3 第一步每个按钮 data = 「配对星座1 」+ 星座名（点第一次进第二步）',
    !!pairSpec && pairSpec.keyboard.every(r => r.every(b =>
      signs.indexOf(b.label) >= 0 && b.data === C.PAIR_STEP1_PREFIX + ' ' + b.label)))

  // C4~C5 前端真跑：按钮排列确实会被解析并显示（修复图 3 空白）
  const pk = tsCtxMethod('parseKeyboard', { typeToIdx: () => 0 })
  const rows = pk.call({ newEmptyRow: () => ({ _id: 'empty', buttons: [] }) }, pairSpec.keyboard)
  const parsedBtns = rows.reduce((a, r) => a.concat((r.buttons || []).filter(b => b.label)), [])
  ok('C4 前端 parseKeyboard 真跑：解析出 4 行 / 12 个可显示按钮（配对卡片下方不再空白）',
    rows.length === 4 && parsedBtns.length === 12, { rows: rows.length, buttons: parsedBtns.length })
  ok('C5 解析后 label / data 逐字保留（按钮不会被清空）',
    parsedBtns.length === 12 && parsedBtns.every(b => b.data === C.PAIR_STEP1_PREFIX + ' ' + b.label),
    parsedBtns.slice(0, 2))

  // C6~C9 第二步动态选择页
  const p2 = C.pairStep1Page('配对星座1 白羊座')
  const p2Btns = p2 ? p2.keyboard.reduce((a, r) => a.concat(r), []) : []
  ok('C6 点第一个星座 → 出第二步选择页且写明已选星座',
    !!(p2 && p2.content.indexOf('白羊座') >= 0 && Array.isArray(p2.keyboard)), p2 && p2.content)
  ok('C7 第二步 4 行 / 12 钮、含已选星座本身（支持同星座配对，QQ 5×3 上限内）',
    p2.keyboard.length === 4 && p2Btns.length === 12 &&
    p2Btns.every(b => b.label !== '白羊座' || b.data === '白羊座 配 白羊座'),
    p2Btns.map(b => b.label))
  ok('C8 第二步每个按钮 data = 「第一个星座 配 本按钮星座」，点完即真查询',
    p2Btns.every(b => b.data === '白羊座 配 ' + b.label && P.claim(b.data) === true),
    p2Btns.slice(0, 2).map(b => b.data))
  ok('C9 12 个星座都能当第一个星座，144 种组合（含同星座 12 种）全部生成合法 data 且被配对插件认领',
    signs.every(first => {
      const page = C.pairStep1Page(C.PAIR_STEP1_PREFIX + ' ' + first)
      const bs = page ? page.keyboard.reduce((a, r) => a.concat(r), []) : []
      return bs.length === 12 && bs.every(b => b.data === C.pairQueryFor(first, b.label) && P.claim(b.data))
    }))

  // C10~C11 fail-closed
  ok('C10 pairQueryFor：非法星座 / 空值 fail-closed，同星座合法（2026-11-16 放开同星座配对）',
    C.pairQueryFor('白羊座', '白羊座') === '白羊座 配 白羊座' &&
    C.pairQueryFor('喵喵座', '金牛座') === null &&
    C.pairQueryFor('', '金牛座') === null && C.pairQueryFor('白羊座', null) === null)
  ok('C11 第一步解析非法文本 fail-closed（非星座 / 空 / 其它前缀 / 多参）',
    C.parsePairStep1('配对星座1 喵喵座') === null && C.parsePairStep1('配对星座1') === null &&
    C.parsePairStep1('白羊座') === null && C.parsePairStep1('配对星座1 白羊座 金牛座') === null &&
    C.pairStep1Page('星座配对') === null)

  // C12~C17 端到端：半生成态 → command/list 补齐 → 点配对 → 第一步 → 第二步 → 桩 HTTP 真查询
  const h = await halfState()
  await h.call('command/list', {})
  const db = asDb(h.coll)
  const ctx = { botAppId: 'bot1' }
  const tpl1 = await rc.lookupTemplate(db, '星座配对', ctx)
  const off1 = tpl1 ? kbLib.toOfficial(tpl1.keyboard) : null
  const rows1 = (off1 && off1.content && off1.content.rows) || []
  const datas1 = rows1.reduce((a, r) => a.concat((r.buttons || []).map(b => b.action && b.action.data)), [])
  ok('C12 点子菜单「星座配对」→ 出第一步 12 星座选择页（4×3，data 带内部前缀）',
    !!(tpl1 && tpl1._source === 'custom_command') && rows1.length === 4 &&
    rows1.reduce((n, r) => n + r.buttons.length, 0) === 12 &&
    datas1.every(d => d && d.indexOf(C.PAIR_STEP1_PREFIX + ' ') === 0), datas1.slice(0, 2))
  const tpl2 = await rc.lookupTemplate(db, datas1[0], ctx)
  const off2 = tpl2 ? kbLib.toOfficial(tpl2.keyboard) : null
  const rows2 = (off2 && off2.content && off2.content.rows) || []
  const datas2 = rows2.reduce((a, r) => a.concat((r.buttons || []).map(b => b.action && b.action.data)), [])
  ok('C13 点第一个星座 → lookupTemplate 动态分支出第二步页（_source 正确、12 钮含同星座）',
    !!(tpl2 && tpl2._source === 'constellation_pair_step1') && rows2.length === 4 &&
    rows2.reduce((n, r) => n + r.buttons.length, 0) === 12 && tpl2.content.indexOf('白羊座') >= 0,
    tpl2 && tpl2._source)
  ok('C14 第二步按钮 data 全为自然配对串（含同星座），全被配对插件认领、不被运势插件抢',
    datas2.length === 12 && datas2.every(d => P.claim(d) === true && H.claim(d) === false),
    datas2.slice(0, 2))
  ok('C15 用户自建同名 custom_command 优先于动态分支（优先级链不变）',
    await (async () => {
      await h.coll('custom_commands').insertOne({
        ...h.S, module: 'menu_other', name: datas1[0], reply: '用户自己的回复', enabled: true
      })
      const t = await rc.lookupTemplate(db, datas1[0], ctx)
      return !!(t && t._source === 'custom_command' && t.content === '用户自己的回复')
    })())
  await h.coll('bot_config').insertOne({ ...h.S, type: 'plugin_runtime_state', disabled: {} })
  const pctx = { botAppId: 'bot1', ownerUserId: 'u1', isC2C: true, openid: 'OPENID' }
  const http = makeHttp()
  const r = await BRIDGE.resolve(db, datas2[0], pctx, { http, credentialFor: async () => G_KEY })
  ok('C16 点第二个星座 → 配对插件 /872-2 真查询（桩 HTTP、零公网）',
    r.claimed === true && r.source === 'plugin:horoscope-pairing-showapi' &&
    http.calls.some(c => c.path === '/872-2') && r.content.indexOf('综合配对指数') >= 0,
    { source: r.source, paths: http.calls.map(c => c.path) })
  const http2 = makeHttp()
  const r2 = await BRIDGE.resolve(db, '白羊座', pctx, { http: http2, credentialFor: async () => G_KEY })
  ok('C17 星座运势仍由 /872-1 认领（两步流程零外溢到运势插件）',
    r2.claimed === true && r2.source === 'plugin:horoscope-showapi' &&
    http2.calls.every(c => c.path === '/872-1'), http2.calls.map(c => c.path))

  // C18~C20 旧默认行幂等迁移（真实库已写过补齐标记，必须仍能升级）
  {
    const st = makeStore()
    const { handlers } = loadCmds(CMDS_JS)
    const s = { ownerUserId: 'u1', botAppId: 'bot1' }
    await st.col('bot_modules').insertOne({ ...s, id: sid, name: '星座助手', enabled: true })
    await st.col('bot_config').insertOne({ ...s, type: C.SEEDED_TYPE, added: 2 })
    await st.col('custom_commands').insertOne({ ...s, id: 'cc_old', module: sid, name: '星座配对',
      label: '💞 星座配对', data: '白羊座 配 金牛座',
      reply: '💞 两个星座的配对指数与缘分解析\n直接说：白羊座 配 金牛座',
      keyboard: null, enabled: true, builtin: false, sourceType: 'constellation-child' })
    const call = () => handlers['command/list']({ payload: {}, user: { uid: 'u1', botAppId: 'bot1' }, coll: st.col })
    await call()
    const row = st.data['custom_commands'].find(c => c.name === '星座配对')
    ok('C18 老库已写补齐标记，旧默认配对行仍被幂等升级（data / reply / 12 钮键盘）',
      !!row && row.data === '星座配对' && Array.isArray(row.keyboard) && row.keyboard.length === 4 &&
      row.reply.indexOf('分两次') >= 0, row && { data: row.data, kb: row.keyboard && row.keyboard.length })
    const snap = JSON.stringify({ data: row.data, reply: row.reply, keyboard: row.keyboard })
    await call()
    const row2 = st.data['custom_commands'].find(c => c.name === '星座配对')
    const canon = st.data['custom_commands'].filter(c => c.id === 'cc_menu_constellation_0' || c.id === 'cc_menu_constellation_1')
    ok('C19 二次读取幂等（升级只发生一次：旧行 data/回复/键盘不变，且模块自愈补满 2 个权威子命令）',
      !!row2 && JSON.stringify({ data: row2.data, reply: row2.reply, keyboard: row2.keyboard }) === snap &&
      canon.length === 2, { snapEqual: !!row2 && JSON.stringify({ data: row2.data, reply: row2.reply, keyboard: row2.keyboard }) === snap, canon: canon.length })
  }
  {
    const st = makeStore()
    const { handlers } = loadCmds(CMDS_JS)
    const s = { ownerUserId: 'u1', botAppId: 'bot1' }
    await st.col('bot_modules').insertOne({ ...s, id: sid, name: '星座助手', enabled: true })
    await st.col('custom_commands').insertOne({ ...s, id: 'cc_mine', module: sid, name: '星座配对',
      label: '💞 星座配对', data: '白羊座 配 金牛座', reply: '我自己的文案',
      keyboard: null, enabled: true, builtin: false, sourceType: 'constellation-child' })
    await handlers['command/list']({ payload: {}, user: { uid: 'u1', botAppId: 'bot1' }, coll: st.col })
    const row = st.data['custom_commands'].find(c => c.name === '星座配对')
    ok('C20 用户改过 reply 的旧行零改动（升级绝不覆盖用户数据）',
      row.reply === '我自己的文案' && row.data === '白羊座 配 金牛座' && !row.keyboard, row)
  }
  const GW_JS = fs.readFileSync(path.join(ROOT, 'server/src/qqGateway.js'), 'utf8')
  ok('C21 网关零改动：两步选择靠按钮 data 自包含，不引入会话状态 / 归一化分支',
    GW_JS.indexOf('constellationModule') < 0 && GW_JS.indexOf('parsePairStep2') < 0)
}

// ───────────────────────── D. 变异翻红 ─────────────────────────
async function runD() {
  section('D. 变异翻红')
  const user = { uid: 'u1', botAppId: 'bot1' }

  // M1：播种被关 → 模板库不再出现 menu_constellation
  {
    const mutated = replaceOnce(CMDS_JS,
      'if (!hasStandby && !activeMod && !inOrder) {',
      'if (false) {',
      'M1 关播种')
    const store = makeStore()
    const { handlers } = loadCmds(mutated)
    const coll = store.col
    const call = async (a, p) => handlers[a]({ payload: p, user, coll })
    const lt = await call('command/list_module_templates', {})
    ok('M1 变异：关播种后模板库不再出现 menu_constellation（翻红）',
      !(lt.data.userTemplates || []).some(t => t.id === 'menu_constellation'), lt.data.userTemplates)
    mutations++
  }

  // M2：激活不写 moduleOrder → 模块不进入一级按钮序
  {
    const mutated = replaceOnce(CMDS_JS,
      'os.moduleOrder = (os.moduleOrder || []).concat(modId); ',
      '/* mutated: skip order */ ',
      'M2 不写 moduleOrder')
    const store = makeStore()
    const { handlers } = loadCmds(mutated)
    const coll = store.col
    const call = async (a, p) => handlers[a]({ payload: p, user, coll })
    await call('command/template_activate', { id: 'menu_constellation' })
    const oc = store.data['bot_config'] ? store.data['bot_config'].find(d => d.type === 'command_order_override') : null
    const os = (oc && oc.moduleOrder) || []
    ok('M2 变异：激活不写 moduleOrder 则不进入一级按钮序（翻红）', os.indexOf('menu_constellation') < 0, os)
    mutations++
  }

  // M3：去掉 command/list 里的自愈调用 → 半生成态永不补齐
  {
    const mutated = replaceOnce(CMDS_JS,
      '    try { await constellation.ensureChildren(coll, s) } catch (e) { /* 自愈失败不阻断目录读取 */ }',
      '    /* mutated: no self-heal */',
      'M3 去掉自愈调用')
    const st = makeStore()
    const { handlers } = loadCmds(mutated)
    const s = { ownerUserId: 'u1', botAppId: 'bot1' }
    await st.col('bot_modules').insertOne({ ...s, id: 'menu_constellation', name: '星座助手', enabled: true })
    await handlers['command/list']({ payload: {}, user, coll: st.col })
    const n = (await st.col('custom_commands').find({ ...s, module: 'menu_constellation' }).toArray()).length
    ok('M3 变异：去掉自愈 → 半生成态仍 0 个按钮（翻红）', n === 0, n)
    mutations++
  }

  // M4：去掉「模块必须激活」门控 → 未激活（收回模板库）的模块也被写
  {
    const mutatedConst = compileConstellation(replaceOnce(CONST_JS,
      "  if (!mod || mod.enabled === false) return { added: 0, reason: 'module-not-active' }",
      '  /* mutated: skip active gate */',
      'M4 去激活门控'))
    const st = makeStore()
    const { handlers } = loadCmds(CMDS_JS, { '../data/constellationModule': mutatedConst })
    const s = { ownerUserId: 'u1', botAppId: 'bot1' }
    await handlers['command/list']({ payload: {}, user, coll: st.col })
    const n = (await st.col('custom_commands').find({ ...s, module: 'menu_constellation' }).toArray()).length
    ok('M4 变异：未激活也被写入 2 行（翻红）', n === 2, n)
    mutations++
  }

  // M5：去掉「缺失即补种」修复分支 → 用户删到只剩 1 行后不被补满（模块残缺、会消失，翻红）
  {
    const mutatedConst = compileConstellation(replaceOnce(CONST_JS,
      '  if (marked && rows.length < expected) {',
      '  if (false) {',
      'M5 去修复分支'))
    const st = makeStore()
    const { handlers } = loadCmds(CMDS_JS, { '../data/constellationModule': mutatedConst })
    const s = { ownerUserId: 'u1', botAppId: 'bot1' }
    await st.col('bot_modules').insertOne({ ...s, id: 'menu_constellation', name: '星座助手', enabled: true })
    await handlers['command/list']({ payload: {}, user, coll: st.col })            // 首次播种 2 行 + 补齐标记
    await st.col('custom_commands').deleteMany({ ...s, module: 'menu_constellation' })
    await st.col('custom_commands').insertOne({ ...s, id: 'cc_menu_constellation_0', module: 'menu_constellation', enabled: true })  // 删到只剩 1 行
    await handlers['command/list']({ payload: {}, user, coll: st.col })
    const n = (await st.col('custom_commands').find({ ...s, module: 'menu_constellation' }).toArray()).length
    ok('M5 变异：用户删到 1 行后不被补满（仍 1 行，翻红）', n === 1, n)
    mutations++
  }

  // M6：去掉「原始 0 行」门控 → 覆盖用户已有 / 已停用 / 已入库的按钮
  {
    const mutatedConst = compileConstellation(replaceOnce(CONST_JS,
      '  if (rows.length > 0) {',
      '  if (false) {',
      'M6 去原始行数门控'))
    const st = makeStore()
    const { handlers } = loadCmds(CMDS_JS, { '../data/constellationModule': mutatedConst })
    const s = { ownerUserId: 'u1', botAppId: 'bot1' }
    await st.col('bot_modules').insertOne({ ...s, id: 'menu_constellation', name: '星座助手', enabled: true })
    await st.col('custom_commands').insertOne({ ...s, id: 'mine', module: 'menu_constellation', name: '我的自定义', reply: '用户原文案', enabled: true })
    await handlers['command/list']({ payload: {}, user, coll: st.col })
    const rows = await st.col('custom_commands').find({ ...s, module: 'menu_constellation' }).toArray()
    ok('M6 变异：用户已有行被额外插入 2 行（翻红）', rows.length === 3, rows.map(c => c.name))
    mutations++
  }

  // M7：去掉 QQ 侧只读兜底 → 库半生成时点一级按钮仍进不去
  {
    const mutatedReply = compileReply(replaceOnce(REPLY_JS,
      '    if (!rawForMod.length && String(mod.id) === constellation.STANDBY_ID) {',
      '    if (false) {',
      'M7 去QQ兜底'), require(path.join(ROOT, 'server/src/data/constellationModule')))
    const st = makeStore()
    const s = { ownerUserId: 'u1', botAppId: 'bot1' }
    await st.col('bot_modules').insertOne({ ...s, id: 'menu_constellation', name: '星座助手', icon: '🔮', enabled: true })
    await st.col('bot_config').insertOne({ ...s, type: 'command_order_override', moduleOrder: ['menu_constellation'], order: {}, disabledModules: [] })
    const um = await mutatedReply.userModuleMenuForBot(asDb(st.col), { botAppId: 'bot1' }, '星座助手')
    ok('M7 变异：去掉只读兜底后半生成态 QQ 子菜单消失（翻红）', um === null, um && um.name)
    mutations++
  }

  // M8：去掉配对第一步键盘 → 配对卡片下方 12 钮消失（复现截图空白）
  {
    const mutated = compileConstellation(replaceOnce(CONST_JS,
      '      keyboard: PAIR_STEP1_KEYBOARD,',
      '      keyboard: null,',
      'M8 去第一步键盘'))
    ok('M8 变异：去掉第一步键盘 → 配对卡片下方无按钮（翻红）',
      mutated.spec.commands.find(c => c.name === '星座配对').keyboard === null)
    mutations++
  }

  // M9：去掉 lookupTemplate 动态分支 → 点第一个星座后没有第二步页
  {
    const mutatedReply = compileReply(replaceOnce(REPLY_JS,
      '  if (pairStep) {',
      '  if (false) {',
      'M9 去动态分支'), require(path.join(ROOT, 'server/src/data/constellationModule')))
    const st = makeStore()
    const t = await mutatedReply.lookupTemplate(asDb(st.col), '配对星座1 白羊座', { botAppId: 'bot1' })
    ok('M9 变异：去掉动态分支 → 点第一个星座后没有第二步页（翻红）', t === null, t && t._source)
    mutations++
  }

  // M10：去掉组合白名单 → 非法星座被编造成配对串
  {
    const mutated = compileConstellation(replaceOnce(CONST_JS,
      '  if (SIGNS.indexOf(first) < 0 || SIGNS.indexOf(second) < 0) return null',
      '  if (false) return null',
      'M10 去组合校验'))
    ok('M10 变异：去掉白名单 → 非法星座被编造成配对串（翻红）',
      mutated.pairQueryFor('喵喵座', '汪汪座') === '喵喵座 配 汪汪座')
    mutations++
  }

  // M11：去掉迁移的「用户自定义 reply」门控 → 覆盖用户数据
  {
    const mutated = compileConstellation(replaceOnce(CONST_JS,
      "    if (String(row.reply || '') !== LEGACY_PAIR_ROW.reply) continue",
      '    /* mutated: skip reply gate */',
      'M11 去用户数据门控'))
    const st = makeStore()
    const { handlers } = loadCmds(CMDS_JS, { '../data/constellationModule': mutated })
    const s = { ownerUserId: 'u1', botAppId: 'bot1' }
    await st.col('bot_modules').insertOne({ ...s, id: 'menu_constellation', name: '星座助手', enabled: true })
    await st.col('custom_commands').insertOne({ ...s, id: 'cc_mine', module: 'menu_constellation',
      name: '星座配对', label: '💞 星座配对', data: '白羊座 配 金牛座', reply: '我自己的文案',
      keyboard: null, enabled: true, builtin: false, sourceType: 'constellation-child' })
    await handlers['command/list']({ payload: {}, user: { uid: 'u1', botAppId: 'bot1' }, coll: st.col })
    const row = st.data['custom_commands'].find(c => c.name === '星座配对')
    ok('M11 变异：去掉用户数据门控 → 用户自定义文案被覆盖（翻红）',
      !!row && row.reply !== '我自己的文案' && row.data === '星座配对', row && row.reply)
    mutations++
  }

  // M12：去掉第一步白名单 → 任意文本都被当成星座生成第二步页
  {
    const mutated = compileConstellation(replaceOnce(CONST_JS,
      '  return SIGNS.indexOf(star) >= 0 ? star : null',
      '  return star || null',
      'M12 去第一步白名单'))
    ok('M12 变异：去掉白名单 → 任意文本都被当星座生成第二步页（翻红）',
      !!mutated.pairStep1Page('配对星座1 喵喵座'))
    mutations++
  }
}

// M 段前置：旧行幂等迁移真跑（旧默认行升级选择页；用户自定义行绝不覆盖；二次运行幂等）
async function runM() {
  section('M. 旧行幂等迁移（星座运势 12 星座选择页）')
  const store = makeStore()
  const { handlers } = loadCmds(CMDS_JS)
  const user2 = { uid: 'u1', botAppId: 'bot1' }
  const SCOPE = { ownerUserId: 'u1', botAppId: 'bot1' }
  const coll = store.col
  const call = async (a, p) => handlers[a]({ payload: p, user: user2, coll })
  const sid = 'menu_constellation'
  // 旧版模板（standby）+ 旧版激活行（data=白羊座、无键盘）
  await coll('bot_module_templates').insertOne(Object.assign({}, SCOPE, {
    id: sid, sourceType: 'standby', sourceId: sid, name: '🔮 星座助手', icon: '🔮', desc: '',
    commands: [
      { name: '星座运势', label: '🔮 星座运势', data: '白羊座', reply: '', keyboard: null, parent: '' },
      { name: '星座配对', label: '💞 星座配对', data: '白羊座 配 金牛座', reply: '', keyboard: null, parent: '' }
    ],
    module: sid, createdAt: new Date()
  }))
  await coll('bot_modules').insertOne(Object.assign({}, SCOPE, { id: sid, name: '🔮 星座助手', icon: '🔮', enabled: true, desc: '' }))
  await coll('custom_commands').insertOne(Object.assign({}, SCOPE, {
    id: 'cc_luck', module: sid, name: '星座运势', label: '🔮 星座运势', data: '白羊座', reply: '', keyboard: null, parent: '', enabled: true
  }))
  await call('command/list_module_templates', {})
  const row1 = store.data['custom_commands'].find(c => c.name === '星座运势')
  ok('旧默认激活行已升级（data=星座运势 + 12 钮键盘）',
    !!(row1 && row1.data === '星座运势' && Array.isArray(row1.keyboard) && row1.keyboard.length === 4), row1)
  const tpl1 = store.data['bot_module_templates'].find(t => t.sourceId === sid)
  const tc1 = (tpl1.commands || []).find(c => c.name === '星座运势')
  ok('旧默认模板条目同步升级', !!(tc1 && tc1.data === '星座运势' && Array.isArray(tc1.keyboard)), tc1)
  // 二次运行：已升级的行不再被改写（幂等）
  row1.reply = '用户自定义回复'
  const before = JSON.stringify(row1.keyboard)
  await call('command/list_module_templates', {})
  const row2 = store.data['custom_commands'].find(c => c.name === '星座运势')
  ok('二次运行幂等（键盘不变、自定义回复不被覆盖）',
    row2.reply === '用户自定义回复' && JSON.stringify(row2.keyboard) === before, row2 && row2.reply)
}

;(async () => {
  await runA()
  await runB()
  await runC()
  await runM()
  await runD()
  console.log('\n[verify-constellation-standby] ' + pass + ' passed, ' + fail + ' failed, ' + mutations + ' mutations')
  if (fail > 0) { console.log('FAILED: ' + bad.join(' | ')); process.exit(1) }
  process.exit(0)
})()
