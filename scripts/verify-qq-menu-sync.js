'use strict'
/**
 * QQ 主菜单与命令库「移出 / 启用」同步守卫（真跑 + 变异翻红）
 * ─────────────────────────────────────────────────────────
 * 需求（用户截图）：把一级按钮拖入「一级模板库」（停用）后，
 *   1. QQ 机器人主菜单必须同步移除该按钮（此前只重排不剔除，本机花园 / 加群仍留在菜单里）；
 *   2. 重新启用 / 添加的按钮，QQ 主菜单同步恢复；
 *   3. 软件九宫格上方不再保留已拖出的按钮（只在底部模板库出现）。
 *
 * 校验：
 *   A. menu.mainMenuKeyboardForOrder 真跑：无覆盖 15 钮全在；disabledModules 剔除；
 *      moduleOrder 排序 + disabled 剔除同时生效；空 order + disabled 也剔除。
 *   B. replyCatalog.readMainMenuOrder / mainMenuKeyboardForBot 真跑（mock db）：
 *      读 command_order_override.disabledModules → 键盘剔除对应按钮。
 *   C. 后端 action 真跑：template_bank(builtin) 写 disabledModules + 移出 moduleOrder；
 *      module_toggle 停用/启用同口径；template_activate 清 disabledModules + 回 moduleOrder；
 *      reset_builtin 清空 disabledModules。
 *   D. 前端源码契约：buildMenuView 跳过 enabled===false 的模块（九宫格 + 系统命令两处）。
 *   E. 变异翻红：M1 menuCatalog 去掉 disabled 过滤 → 停用按钮重回键盘；M2 template_bank
 *      不写 disabledModules → 停用集合为空。
 *
 * 运行：node scripts/verify-qq-menu-sync.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const MENU_JS = fs.readFileSync(path.join(ROOT, 'server/src/data/menuCatalog.js'), 'utf8')
const CMDS_JS = fs.readFileSync(path.join(ROOT, 'server/src/actions/commands.js'), 'utf8')
const TSX = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx'), 'utf8')

let pass = 0, fail = 0, mutations = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function has(s, t) { return String(s).indexOf(t) >= 0 }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

// ── 工具 ──
function evalModule(src, requireShim) {
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', src)(
    requireShim || (id => require(id)), mod, mod.exports, __filename, ROOT)
  return mod.exports
}
function labelsOf(kb) {
  const out = []
  const rows = (kb && kb.content && Array.isArray(kb.content.rows)) ? kb.content.rows : []
  for (const r of rows) for (const b of (r.buttons || [])) {
    out.push(String((b.render_data && b.render_data.label) || ''))
  }
  return out
}
function makeStore() {
  const data = {}
  const matchDoc = (d, q) => {
    if (!q || typeof q !== 'object') return true
    for (const k in q) if (Object.prototype.hasOwnProperty.call(q, k) && String(d[k]) !== String(q[k])) return false
    return true
  }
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
function loadCmds(src) {
  const handlers = {}
  const baseDir = path.join(ROOT, 'server/src/actions')
  const req = (id) => (id.charAt(0) === '.') ? require(path.resolve(baseDir, id)) : require(id)
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', src)(
    req, mod, mod.exports, path.join(baseDir, 'commands.js'), baseDir)
  mod.exports.regAll((name, fn) => { handlers[name] = fn })
  return { handlers, mod: mod.exports }
}

// ───────────────── A. mainMenuKeyboardForOrder 真跑 ─────────────────
function runA() {
  section('A. mainMenuKeyboardForOrder（menuCatalog）')
  const menu = evalModule(MENU_JS)

  const kbDef = menu.mainMenuKeyboardForOrder([])
  const lbDef = labelsOf(kbDef)
  ok('默认序 15 钮全在', lbDef.length === 15 && has(lbDef.join('|'), '本机花园') && has(lbDef.join('|'), '加群'), lbDef.length)

  const kbDis = menu.mainMenuKeyboardForOrder([], ['menu_local_garden', 'menu_join'])
  const lbDis = labelsOf(kbDis)
  ok('停用 本机花园/加群 后只剩 13 钮', lbDis.length === 13, lbDis.length)
  ok('停用按钮标签不出现在键盘', !has(lbDis.join('|'), '本机花园') && !has(lbDis.join('|'), '加群'), lbDis)

  // 排序 + 停用同时生效：把 菜谱大全 提到首位，停用 本机花园
  const kbMix = menu.mainMenuKeyboardForOrder(['menu_recipe', 'menu_garden', 'menu_community'], ['menu_local_garden'])
  const lbMix = labelsOf(kbMix)
  ok('排序 + 停用同时生效：首位是菜谱大全且本机花园不在', lbMix.length === 14 && lbMix[0].indexOf('菜谱大全') >= 0 && !has(lbMix.join('|'), '本机花园'), lbMix.slice(0, 3))

  // 未覆盖到的启用内置保持默认序补在末尾
  const kbPart = menu.mainMenuKeyboardForOrder(['menu_recipe'])
  const lbPart = labelsOf(kbPart)
  ok('moduleOrder 只给 1 个时其余按默认序补齐（15 钮）', lbPart.length === 15 && lbPart[0].indexOf('菜谱大全') >= 0, lbPart.slice(0, 3))
}

// ───────────────── B. replyCatalog 读禁用集合 → QQ 键盘 ─────────────────
async function runB() {
  section('B. replyCatalog.readMainMenuOrder / mainMenuKeyboardForBot（mock db）')
  const rc = require(path.join(ROOT, 'server/src/replyCatalog.js'))
  const menu = require(path.join(ROOT, 'server/src/data/menuCatalog.js'))

  const row = { botAppId: 'bot1', type: 'command_order_override', moduleOrder: ['menu_recipe', 'menu_garden'], disabledModules: ['menu_local_garden', 'menu_join'] }
  const db = { collection: () => ({ findOne: async () => row }) }
  const st = await rc.readMainMenuOrder(db, 'bot1')
  ok('readMainMenuOrder 返回 moduleOrder + disabled',
    Array.isArray(st.moduleOrder) && st.moduleOrder.length === 2 && st.disabled.length === 2, st)

  const kb = await rc.mainMenuKeyboardForBot(db, { botAppId: 'bot1' })
  const lb = labelsOf(kb)
  ok('QQ 主菜单键盘剔除停用钮（13 钮）', lb.length === 13, lb.length)
  ok('停用钮标签不在键盘', !has(lb.join('|'), '本机花园') && !has(lb.join('|'), '加群'), lb)
  ok('moduleOrder 首位菜谱大全生效', lb[0].indexOf('菜谱大全') >= 0, lb.slice(0, 2))

  // 与 menuCatalog 直算结果一致（同源校验）
  const kb2 = menu.mainMenuKeyboardForOrder(row.moduleOrder, row.disabledModules)
  ok('replyCatalog 输出与 menuCatalog 直算逐字一致', JSON.stringify(kb) === JSON.stringify(kb2))

  // db 异常 → 退回默认 15 钮（绝不打空主菜单）
  const badDb = { collection: () => { throw new Error('db down') } }
  const st2 = await rc.readMainMenuOrder(badDb, 'bot1')
  ok('db 异常回退空覆盖', st2.moduleOrder.length === 0 && st2.disabled.length === 0, st2)
  const kb3 = await rc.mainMenuKeyboardForBot(badDb, { botAppId: 'bot1' })
  ok('db 异常时键盘回退默认 15 钮', labelsOf(kb3).length === 15, labelsOf(kb3).length)
}

// ───────────────── C. 后端 action 真跑 ─────────────────
async function runC() {
  section('C. 后端 action：bank / toggle / activate / reset 同步 disabledModules')
  const store = makeStore()
  const { handlers } = loadCmds(CMDS_JS)
  const user = { uid: 'u1', botAppId: 'bot1' }
  const coll = store.col
  const call = async (action, payload) => handlers[action]({ payload, user, coll })
  const orderDoc = () => store.data['bot_config'].find(d => d.type === 'command_order_override') || {}

  // template_bank（内置）：本机花园 / 加群 拖入模板库
  const bk1 = await call('command/template_bank', { id: 'menu_local_garden' })
  ok('template_bank(menu_local_garden) 成功', bk1 && bk1.ok, bk1)
  ok('bank 后 disabledModules 含 menu_local_garden', (orderDoc().disabledModules || []).indexOf('menu_local_garden') >= 0, orderDoc().disabledModules)
  ok('bank 后 moduleOrder 不含 menu_local_garden', (orderDoc().moduleOrder || []).indexOf('menu_local_garden') < 0, orderDoc().moduleOrder)
  const bk2 = await call('command/template_bank', { id: 'menu_join' })
  ok('template_bank(menu_join) 成功', bk2 && bk2.ok, bk2)
  ok('两个停用钮都进 disabledModules', (orderDoc().disabledModules || []).length === 2, orderDoc().disabledModules)

  // QQ 键盘视角：网关按 botAppId 读 → 两钮剔除
  const menu = require(path.join(ROOT, 'server/src/data/menuCatalog.js'))
  const kbAfterBank = menu.mainMenuKeyboardForOrder(orderDoc().moduleOrder || [], orderDoc().disabledModules || [])
  const lbAfterBank = labelsOf(kbAfterBank)
  ok('bank 后 QQ 主菜单 13 钮且两停用钮不在', lbAfterBank.length === 13 && !has(lbAfterBank.join('|'), '本机花园') && !has(lbAfterBank.join('|'), '加群'), lbAfterBank.length)

  // module_toggle 停用第三个（黄历查询）→ 同口径进 disabledModules
  const tg = await call('command/module_toggle', { module: 'menu_lunar', enabled: false })
  ok('module_toggle 停用成功', tg && tg.ok, tg)
  ok('toggle 停用后 disabledModules 含 menu_lunar', (orderDoc().disabledModules || []).indexOf('menu_lunar') >= 0, orderDoc().disabledModules)
  ok('toggle 停用后 moduleOrder 不含 menu_lunar', (orderDoc().moduleOrder || []).indexOf('menu_lunar') < 0, orderDoc().moduleOrder)
  // toggle 重新启用 → 移出 disabledModules + 回 moduleOrder
  await call('command/module_toggle', { module: 'menu_lunar', enabled: true })
  ok('toggle 启用后 disabledModules 不含 menu_lunar', (orderDoc().disabledModules || []).indexOf('menu_lunar') < 0, orderDoc().disabledModules)
  ok('toggle 启用后 moduleOrder 含 menu_lunar', (orderDoc().moduleOrder || []).indexOf('menu_lunar') >= 0, orderDoc().moduleOrder)

  // template_activate（内置）：重新启用 加群 → disabledModules 清该钮 + 回 moduleOrder
  const act = await call('command/template_activate', { id: 'menu_join' })
  ok('template_activate(menu_join) 成功', act && act.ok, act)
  ok('激活后 disabledModules 不含 menu_join', (orderDoc().disabledModules || []).indexOf('menu_join') < 0, orderDoc().disabledModules)
  ok('激活后 moduleOrder 含 menu_join', (orderDoc().moduleOrder || []).indexOf('menu_join') >= 0, orderDoc().moduleOrder)
  const kbAfterAct = menu.mainMenuKeyboardForOrder(orderDoc().moduleOrder || [], orderDoc().disabledModules || [])
  ok('激活后 QQ 主菜单恢复加群钮', has(labelsOf(kbAfterAct).join('|'), '加群'), labelsOf(kbAfterAct).length)

  // reset_builtin：全部恢复默认，disabledModules 清空
  const rb = await call('command/reset_builtin', {})
  ok('reset_builtin 成功', rb && rb.ok, rb)
  ok('reset 后 disabledModules 清空', (orderDoc().disabledModules || []).length === 0, orderDoc().disabledModules)
  const kbAfterReset = menu.mainMenuKeyboardForOrder(orderDoc().moduleOrder || [], orderDoc().disabledModules || [])
  ok('reset 后 QQ 主菜单回到 15 钮', labelsOf(kbAfterReset).length === 15, labelsOf(kbAfterReset).length)
}

// ───────────────── D. 前端源码契约 ─────────────────
const TSX_N = TSX.replace(/\r\n/g, '\n')
function runD() {
  section('D. 前端 buildMenuView 源码契约')
  ok('九宫格跳过停用模块（enabled===false 不再保留在上方）',
    has(TSX_N, 'if (m.enabled === false) continue'))
  ok('系统命令同口径跳过停用模块',
    has(TSX_N, 'if (m.enabled === false) continue\n    const all = m.commands || []'))
  ok('模板库容器 dropOnBank 仍在（拖回入口不受影响）', has(TSX_N, 'dropOnBank') && has(TSX_N, 'bankModule'))
}

// ───────────────── F. 用户自建模块进 QQ 主菜单 + 点击出子菜单 ─────────────────
async function runF() {
  section('F. 用户自建模块（星座助手）进 QQ 主菜单 + 子菜单解析')
  const menu = require(path.join(ROOT, 'server/src/data/menuCatalog.js'))
  const rc = require(path.join(ROOT, 'server/src/replyCatalog.js'))

  // F1: 纯用户模块补在末尾（16 钮）
  const kb1 = menu.mainMenuKeyboardForOrder([], [], [{ id: 'menu_constellation', name: '星座助手', icon: '🔮' }])
  const lb1 = labelsOf(kb1)
  ok('空序 + 用户模块 → 15 内置 + 星座助手 16 钮', lb1.length === 16 && lb1[15].indexOf('星座助手') >= 0, lb1.slice(14))

  // F2: moduleOrder 排序生效（星座助手排到首位）
  const kb2 = menu.mainMenuKeyboardForOrder(['menu_constellation', 'menu_garden', 'menu_recipe'], [], [{ id: 'menu_constellation', name: '星座助手', icon: '🔮' }])
  const lb2 = labelsOf(kb2)
  ok('moduleOrder 首位是星座助手（用户模块跟序）', lb2.length === 16 && lb2[0].indexOf('星座助手') >= 0, lb2.slice(0, 2))

  // F3: mainMenuKeyboardForBot 经 mock db 读 bot_modules → 星座助手出现在键盘
  const row = { botAppId: 'bot1', type: 'command_order_override', ownerUserId: 'u1', moduleOrder: ['menu_constellation'], disabledModules: ['menu_local_garden', 'menu_join'] }
  const db = {
    collection(name) {
      const arr = name === 'bot_modules'
        ? [{ ownerUserId: 'u1', botAppId: 'bot1', id: 'menu_constellation', name: '星座助手', icon: '🔮', enabled: true }]
        : name === 'custom_commands'
          ? [
              { ownerUserId: 'u1', botAppId: 'bot1', module: 'menu_constellation', name: '星座运势', label: '🔮 星座运势', data: '星座运势', enabled: true },
              { ownerUserId: 'u1', botAppId: 'bot1', module: 'menu_constellation', name: '星座配对', label: '💞 星座配对', data: '星座配对', enabled: true }
            ]
          : []
      return {
        findOne: async (q) => name === 'bot_config' ? row : null,
        find: (q) => ({ toArray: async () => arr })
      }
    }
  }
  const kb3 = await rc.mainMenuKeyboardForBot(db, { botAppId: 'bot1' })
  const lb3 = labelsOf(kb3)
  ok('mainMenuKeyboardForBot：星座助手 + 13 内置（停用 2 钮剔除）', lb3.length === 14 && lb3[0].indexOf('星座助手') >= 0, lb3.length)

  // F4: 点击「星座助手」→ 子菜单键盘（星座运势 / 星座配对，data=触发串）
  const um1 = await rc.userModuleMenuForBot(db, { botAppId: 'bot1' }, '星座助手')
  ok('裸模块名解析出子菜单', !!(um1 && um1.content && um1.keyboard), um1)
  const lb4 = labelsOf(um1.keyboard)
  ok('子菜单含 星座运势/星座配对 两钮', lb4.length === 2 && has(lb4.join('|'), '星座运势') && has(lb4.join('|'), '星座配对'), lb4)
  const datas = (um1.keyboard.content.rows || []).flatMap(r => (r.buttons || []).map(b => b.action.data))
  ok('子菜单按钮 data=真源触发串（星座运势 / 星座配对 两个选择页）', datas.indexOf('星座运势') >= 0 && datas.indexOf('星座配对') >= 0, datas)

  // F5: 『菜单 星座助手』前缀 + id 两种入口都通
  const um2 = await rc.userModuleMenuForBot(db, { botAppId: 'bot1' }, '菜单 星座助手')
  ok('「菜单 星座助手」前缀入口同样解析', !!(um2 && um2.keyboard), um2 && um2.name)
  const um3 = await rc.userModuleMenuForBot(db, { botAppId: 'bot1' }, 'menu_constellation')
  ok('模块 id 入口同样解析', !!(um3 && um3.keyboard), um3 && um3.name)

  // F6: 未命中零影响（普通聊天词不劫持）
  const umNone = await rc.userModuleMenuForBot(db, { botAppId: 'bot1' }, '今天天气不错')
  ok('无关文本不命中自建模块（返回 null）', umNone === null, umNone)
  const umBad = await rc.userModuleMenuForBot(null, { botAppId: 'bot1' }, '星座助手')
  ok('db 缺失安全返回 null', umBad === null, umBad)
}

// ───────────────── G. 自建模块卡片补出子模块按钮（趋吉避凶 → 星座等 5 钮） ─────────────────
async function runG() {
  section('G. 自建模块子菜单的子按钮投影（用户截图：趋吉避凶卡片只见「占验解梦」）')
  const rc = require(path.join(ROOT, 'server/src/replyCatalog.js'))
  const children = [
    { moduleChild: true, childModule: 'menu_constellation', parentCmd: '趋吉避凶', label: '星座助手', data: '星座助手' },
    { moduleChild: true, childModule: 'menu_dream', parentCmd: '趋吉避凶', label: '🔮 周公解梦', data: '周公解梦' },
    { moduleChild: true, childModule: 'menu_lunar', parentCmd: '趋吉避凶', label: '📅 黄历查询', data: '黄历查询' },
    { moduleChild: true, childModule: 'menu_number', parentCmd: '趋吉避凶', label: '🔢 号码吉凶', data: '号码吉凶' },
    { moduleChild: true, childModule: 'menu_zodiac_horoscope', parentCmd: '趋吉避凶', label: '生肖运馆', data: '生肖运馆' }
  ]
  const mkDb = (kids) => ({
    collection(name) {
      const arr = name === 'bot_modules'
        ? [{ ownerUserId: 'u1', botAppId: 'bot1', id: '趋吉避凶', name: '趋吉避凶', cmdName: '占验解梦', enabled: true }]
        : name === 'custom_commands'
          ? [{ ownerUserId: 'u1', botAppId: 'bot1', module: '趋吉避凶', name: '占验解梦', label: '占验解梦', data: '占验解梦', enabled: true }]
          : []
      return {
        findOne: async (q) => name === 'bot_config'
          ? (q.type === 'command_tree_override'
            ? { botAppId: 'bot1', type: 'command_tree_override', children: kids }
            : { botAppId: 'bot1', type: 'command_order_override', ownerUserId: 'u1' })
          : null,
        find: (q) => ({ toArray: async () => arr })
      }
    }
  })
  const db = mkDb(children)
  const ctx = { botAppId: 'bot1' }
  const um = await rc.userModuleMenuForBot(db, ctx, '趋吉避凶')
  ok('G1 自建模块卡片 base 键盘只有模块下命令 1 钮（占验解梦 = 用户截图现象）',
    !!um && labelsOf(um.keyboard).length === 1 && has(labelsOf(um.keyboard)[0], '占验解梦'),
    um && labelsOf(um.keyboard))
  const proj = await rc.childKeyboardForBot(db, ctx, um.keyboard, um.name)
  const labels = labelsOf(proj).join('|')
  ok('G2 投影后补齐 5 个子模块按钮（星座/周公/黄历/号码/生肖）',
    ['星座助手', '周公解梦', '黄历查询', '号码吉凶', '生肖运馆'].every(k => has(labels, k)), labels)
  ok('G2b 子按钮 data 为去前导 emoji 的规范口令（与菜单视图一致）',
    (proj.content.rows || []).flatMap(r => r.buttons || []).some(b => b.action.data === '星座助手'), labels)

  // G3：网关 ③a.5 分支必须接线（这是本次根因：只有函数、没有调用）
  const GW = fs.readFileSync(path.join(ROOT, 'server/src/qqGateway.js'), 'utf8')
  const seg = GW.slice(GW.indexOf('③a.5'), GW.indexOf('③b 本机真实操作'))
  const ANCHOR = 'replyCatalog.childKeyboardForBot(db, catalogCtx, officialKeyboard, um.name)'
  ok('G3 网关 ③a.5 自建模块分支接线 childKeyboardForBot(officialKeyboard, um.name)',
    has(seg, ANCHOR), seg.slice(0, 240))

  // M4：去掉网关接线 → G3 翻红
  {
    const mutated = replaceOnce(GW,
      'officialKeyboard = await ' + ANCHOR + ' || officialKeyboard',
      '/* mutated: no child projection */',
      'M4 去掉 ③a.5 子键盘投影')
    const seg2 = mutated.slice(mutated.indexOf('③a.5'), mutated.indexOf('③b 本机真实操作'))
    ok('M4 变异后 ③a.5 不再有投影接线（翻红）', !has(seg2, ANCHOR))
    mutations++
  }
  // M5：children 清空 → G2 翻红（证明按钮真来自层级覆盖，不是写死）
  {
    const emptyDb = mkDb([])
    const umE = await rc.userModuleMenuForBot(emptyDb, ctx, '趋吉避凶')
    const projE = await rc.childKeyboardForBot(emptyDb, ctx, umE.keyboard, umE.name)
    const lbE = labelsOf(projE).join('|')
    ok('M5 变异：children 清空后投影不出星座等按钮（翻红）',
      !has(lbE, '星座助手'), lbE)
    mutations++
  }
}

// ───────────────── E. 变异翻红 ─────────────────
async function runE() {
  section('E. 变异翻红')
  // M1: menuCatalog 去掉 disabled 过滤 → 停用按钮重回键盘
  {
    const mutated = replaceOnce(MENU_JS,
      "const baseNodes = MAIN_MENU_L1.slice().filter(n =>\n    !disabled.has(MAIN_L1_MODULE_ID[n.cmd]) && !nested.has(MAIN_L1_MODULE_ID[n.cmd])\n  )",
      "const baseNodes = MAIN_MENU_L1.slice()",
      'M1 去掉 disabled 过滤')
    const m = evalModule(mutated)
    const kb = m.mainMenuKeyboardForOrder([], ['menu_local_garden', 'menu_join'])
    const lb = labelsOf(kb)
    ok('M1 变异后停用钮重回键盘（翻红）', lb.length === 15 && has(lb.join('|'), '本机花园'), lb.length)
    mutations++
  }
  // M2: template_bank 不写 disabledModules → 停用集合为空
  {
    const mutated = replaceOnce(CMDS_JS,
      "// 停用的一级内置按钮进入禁用集合，QQ 主菜单据此剔除该钮（与命令库「拖出」同步）\n      os.disabledModules = (os.disabledModules || []).filter(x => x !== id)\n      os.disabledModules.push(id)",
      "/* mutated: skip disabledModules */",
      'M2 bank 不写 disabledModules')
    const store = makeStore()
    const h = loadCmds(mutated).handlers
    const user = { uid: 'u1', botAppId: 'bot1' }
    await h['command/template_bank']({ payload: { id: 'menu_local_garden' }, user, coll: store.col })
    const doc = store.data['bot_config'].find(d => d.type === 'command_order_override') || {}
    ok('M2 变异后 disabledModules 为空（翻红）', (doc.disabledModules || []).length === 0, doc.disabledModules)
    mutations++
  }
  // M3: menuCatalog 用户模块节点被清空 → 星座助手不出现在 QQ 主菜单
  {
    const mutated = replaceOnce(MENU_JS,
      "  const _umNode = (u) => ({\n    icon: String(u.icon || '📁'),\n    title: String(u.name || u.id),\n    // 自建模块：自定义 cmdName 优先，其次历史 data 字段，最后模块名（原行为）\n    data: String(u.cmdName || u.data || u.name || u.id)\n  })",
      "  const _umNode = () => ({ icon: '', title: '', data: '' })",
      'M3 用户模块节点清空')
    const m = evalModule(mutated)
    const kb = m.mainMenuKeyboardForOrder(['menu_constellation'], [], [{ id: 'menu_constellation', name: '星座助手', icon: '🔮' }])
    const lb = labelsOf(kb)
    ok('M3 变异后星座助手不出现在键盘（翻红）', !has(lb.join('|'), '星座助手'), lb.length)
    mutations++
  }
}

;(async () => {
  runA(); runD()
  await runB()
  await runC()
  await runF()
  await runG()
  await runE()
  console.log('\n──────────────────────────────')
  console.log('passed: ' + pass + '  failed: ' + fail + '  mutations: ' + mutations)
  if (fail) { console.log('FAILED: ' + bad.join(' | ')); process.exit(1) }
  process.exit(0)
})().catch(e => { console.error('GUARD ERROR:', e && e.stack || e); process.exit(2) })
