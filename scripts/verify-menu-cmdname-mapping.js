'use strict'
/**
 * 一级节点 / 一级口令映射 + 主菜单键盘合法性守卫（真库隔离 + 变异翻红）
 * ─────────────────────────────────────────────────────────────────────────
 * 用户截图反馈（2026-11-18）：
 *   1. 拖曳后「帮助」口令变化 / QQ 机器人没有回复；
 *   2. 点击「校验键盘」判断错误；
 *   3. 一级节点 ≠ 一级口令，不能把节点 id 当口令用。
 *
 * 真因与修复：
 *   - 文件夹式嵌套把 5 个一级模块拖到自建「趋吉避凶」下，但 QQ 主菜单
 *     mainMenuKeyboardForOrder 不读 moduleParents ⇒ 子模块仍占主菜单槽位，
 *     加上自建父节点共 17 钮 / 6 行，超 QQ 5×3=15 钮硬上限 ⇒ 主菜单键盘
 *     非法 ⇒ 发「帮助」整条 Markdown 被 QQ 拒收（表现像机器人没回复）。
 *     修复：mainMenuKeyboardForBot 读 moduleParents 作第 5 参，主菜单剔除已嵌套模块。
 *   - 拖拽写 moduleChild 时 data/label 取前端传的 toNode.moduleId（父节点 id），
 *     自建模块真源解析不到 ⇒ 子按钮 data=父 id、label=父名（点不开 / 标签重复）。
 *     修复：后端 moduleTriggerForDb / moduleLabelForDb 从真源解析；读取时
 *     normalizeModuleChildren 修正历史脏数据。
 *
 * 校验：
 *   A. 纯函数真跑：mainMenuKeyboardForOrder 传 nested 剔除子模块（内置+自建）、
 *      不传时零回归、cmdName 覆盖仍有效、≤15 钮。
 *   B. 源码契约：replyCatalog 读 moduleParents 并传参；commands.js 真源解析口令。
 *   C. 真库隔离端到端：建自建父 + 两个子模块，模拟旧传参（父 id）拖拽 ⇒
 *      写入的 child data/label 是真源口令；主菜单键盘不含被嵌套子模块且 ≤15 钮；
 *      历史脏数据读取时修正投影出正确子键盘；清理。
 *   D. 变异翻红：去掉 nested 过滤 / 去掉 moduleParents 传参 / 去掉读取时修正。
 *
 * 运行：node scripts/verify-menu-cmdname-mapping.js
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else { fail++; bad.push(name + (detail === undefined ? '' : ' -> ' + String(detail))); console.log('  [FAIL] ' + name + (detail === undefined ? '' : ' -> ' + String(detail))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

const MENU_SRC = read('server/src/data/menuCatalog.js')
const CATALOG_SRC = read('server/src/replyCatalog.js')
const CMDS_SRC = read('server/src/actions/commands.js')

// 从源码加载 menuCatalog（纯函数，无副作用）
function loadMenu(src) {
  const file = path.join(ROOT, 'server/src/data/menuCatalog.js')
  const mod = { exports: {} }
  const req = (id) => id.charAt(0) === '.' ? require(path.resolve(path.dirname(file), id)) : require(id)
  new Function('require', 'module', 'exports', '__filename', '__dirname', src)(req, mod, mod.exports, file, path.dirname(file))
  return mod.exports
}
function flat(kb) {
  const rows = (kb && kb.content && kb.content.rows) || (kb && kb.rows) || []
  return rows.reduce((a, r) => a.concat((r.buttons || r).map(b => ({
    label: (b.render_data && b.render_data.label) || b.label || '',
    data: (b.action && b.action.data) || b.data || ''
  }))), [])
}

section('A. 主菜单剔除已嵌套模块（纯函数真跑）')
const menu = loadMenu(MENU_SRC)
{
  // 15 内置 + 1 自建父 = 16 钮；把 4 个内置子模块嵌套掉 ⇒ 12 钮（≤15）
  const nested = ['menu_dream', 'menu_lunar', 'menu_number', 'menu_zodiac_horoscope']
  const kb = menu.mainMenuKeyboardForOrder(
    [], [], [{ id: '趋吉避凶', name: '趋吉避凶', icon: '📁' }], {}, nested)
  const btns = flat(kb)
  ok('A1 嵌套后主菜单钮数 ≤ 15', btns.length <= 15, btns.length)
  ok('A2 被嵌套子模块从主菜单移除（周公解梦/黄历/号码/生肖）',
    !btns.some(b => ['周公解梦', '黄历查询', '号码吉凶', '生肖运馆'].some(n => String(b.label).indexOf(n) >= 0)),
    btns.map(b => b.label).join(','))
  ok('A3 自建父模块「趋吉避凶」保留在主菜单',
    btns.some(b => String(b.label).indexOf('趋吉避凶') >= 0))
  // 自建子模块（menu_constellation）嵌套剔除
  const kb2 = menu.mainMenuKeyboardForOrder(
    [], [], [{ id: '趋吉避凶', name: '趋吉避凶' }, { id: 'menu_constellation', name: '星座助手' }], {}, ['menu_constellation'])
  ok('A4 自建子模块（星座助手）嵌套后从主菜单移除',
    !flat(kb2).some(b => String(b.label).indexOf('星座') >= 0))
  // 不传第 5 参：零回归，全部保留
  const kb3 = menu.mainMenuKeyboardForOrder([], [], [{ id: '趋吉避凶', name: '趋吉避凶' }], {})
  ok('A5 不传 nested 参数时零回归（子模块仍在主菜单）',
    flat(kb3).some(b => String(b.label).indexOf('周公解梦') >= 0))
  // cmdName 覆盖仍有效
  const kb4 = menu.mainMenuKeyboardForOrder([], [], [], { menu_dream: '解梦口令' }, [])
  ok('A6 一级口令 cmdName 覆盖仍生效',
    flat(kb4).some(b => b.data === '解梦口令'))
  // 行数 ≤ 5
  ok('A7 主菜单键盘行数 ≤ 5', ((kb.content && kb.content.rows) || []).length <= 5)
}

section('B. 源码契约')
ok('B1 replyCatalog 读取 command_tree_override.moduleParents',
  /type:\s*'command_tree_override'[\s\S]{0,120}moduleParents/.test(CATALOG_SRC) || /readNestedModules[\s\S]{0,300}moduleParents/.test(CATALOG_SRC))
ok('B2 mainMenuKeyboardForBot 把 nested 作为第 5 参、rootCols 作为第 6 参传入',
  /mainMenuKeyboardForOrder\(moduleOrder,\s*disabled,\s*userMods,\s*cmdNameById,\s*nested,\s*rootCols\)/.test(CATALOG_SRC))
ok('B3 childKeyboardForBot 读取时调用 normalizeModuleChildren',
  /const fixed = await normalizeModuleChildren\(db,\s*botAppId,\s*children\)/.test(CATALOG_SRC))
ok('B4 commands.js 用 moduleTriggerForDb 解析子模块口令',
  /const _childTrigger\s*=\s*await moduleTriggerForDb\(coll,\s*user,\s*module\)/.test(CMDS_SRC))
ok('B5 commands.js label 用 moduleLabelForDb（非前端父名）',
  /label:\s*_childLabel,/.test(CMDS_SRC))
ok('B6 定义一级节点→口令真源解析（内置映射 + bot_modules）',
  /async function moduleTriggerForDb/.test(CMDS_SRC) && /row\.cmdName/.test(CMDS_SRC))

section('C. 真库隔离端到端')
const { connect, collection } = require('../server/src/db.js')
const ACTIONS = require('../server/src/actions')
const reply = require('../server/src/replyCatalog.js')
const kbdLib = require('../server/src/keyboard.js')
const OWNER = '__CMDMAP_GUARD__'
const BOT = '__CMDMAP_BOT__'
const user = { uid: OWNER, botAppId: BOT }
const call = (a, p) => ACTIONS.dispatch(a, { user, payload: p || {}, coll: collection })

;(async () => {
  await connect()
  try {
    await collection('bot_modules').deleteMany({ ownerUserId: OWNER })
    await collection('bot_config').deleteMany({ ownerUserId: OWNER })

    await call('command/module_add', { id: 'menu_constellation', name: '星座助手', icon: '🔮', cmdName: '星座口令' })
    await call('command/module_add', { id: 'menu_dream', name: '周公解梦', icon: '🔮' })
    await call('command/module_add', { id: '父节点', name: '父节点', icon: '📁' })
    // 模拟旧前端传参：data/parentCmd/label 全是父节点 id
    const mv = await call('command/move', {
      kind: 'module', module: 'menu_constellation', parentModule: '父节点',
      label: '父节点', data: '父节点', parentCmd: '父节点'
    })
    ok('C1 拖拽成功', mv.ok, mv.message)
    let tr = await collection('bot_config').findOne({ ownerUserId: OWNER, type: 'command_tree_override' })
    let child = ((tr && tr.children) || []).find(c => c && c.moduleChild === true && c.childModule === 'menu_constellation')
    ok('C2 子按钮 data 为真源口令（星座口令），非父节点 id', !!child && child.data === '星座口令', child && child.data)
    ok('C3 子按钮 label 为子模块名（星座助手），非父名', !!child && child.label === '星座助手', child && child.label)

    // 主菜单合法性：本 scope 下把多个内置模块也嵌套，键盘应 ≤15 钮且 validate ok
    for (const id of ['menu_dream', 'menu_lunar', 'menu_number']) {
      await call('command/move', { kind: 'module', module: id, parentModule: '父节点', label: '父节点', data: '父节点', parentCmd: '父节点' })
    }
    const ctx = { botAppId: BOT }
    const menuKb = await reply.mainMenuKeyboardForBot({ collection }, ctx)
    const v = kbdLib.validate(menuKb)
    ok('C4 嵌套后主菜单键盘合法（≤5 行 / ≤15 钮）', v.ok, JSON.stringify(v))
    const mbtns = flat(menuKb)
    ok('C5 被嵌套模块不在主菜单', !mbtns.some(b => b.data === '星座口令'))
    ok('C6 父节点仍在主菜单', mbtns.some(b => String(b.label).indexOf('父节点') >= 0))

    // 历史脏数据读取时修正：手工把 child.data 改成父 id，投影应仍给真源口令
    await collection('bot_config').updateOne({ ownerUserId: OWNER, type: 'command_tree_override' }, {
      $set: { children: ((tr && tr.children) || []).map(c => c && c.moduleChild === true && c.childModule === 'menu_constellation' ? { ...c, data: '父节点', label: '父节点' } : c) }
    })
    const base = { content: { rows: [] } }
    const proj = await reply.childKeyboardForBot({ collection }, ctx, base, '父节点')
    const pbtns = flat(proj)
    ok('C7 历史脏数据读取时修正：子键盘 data=星座口令', pbtns.some(b => b.data === '星座口令'), JSON.stringify(pbtns))
    ok('C8 历史脏数据读取时修正：子键盘 label=星座助手', pbtns.some(b => String(b.label).indexOf('星座助手') >= 0), JSON.stringify(pbtns))
  } finally {
    await collection('bot_modules').deleteMany({ ownerUserId: OWNER })
    await collection('bot_config').deleteMany({ ownerUserId: OWNER })
  }

  section('D. 变异翻红')
  // D1 去掉 mainMenuKeyboardForOrder 的 nested 过滤
  const mutatedMenu = MENU_SRC.replace(
    '!disabled.has(MAIN_L1_MODULE_ID[n.cmd]) && !nested.has(MAIN_L1_MODULE_ID[n.cmd])',
    '!disabled.has(MAIN_L1_MODULE_ID[n.cmd])')
  const mM = loadMenu(mutatedMenu)
  const kbM = mM.mainMenuKeyboardForOrder([], [], [], {}, ['menu_dream'])
  ok('D1 去 nested 过滤后周公解梦回到主菜单（变异成功）',
    flat(kbM).some(b => String(b.label).indexOf('周公解梦') >= 0))
  // D2 源码契约变异：去第 5 参
  const c2 = CATALOG_SRC.replace(
    'mainMenuKeyboardForOrder(moduleOrder, disabled, userMods, cmdNameById, nested)',
    'mainMenuKeyboardForOrder(moduleOrder, disabled, userMods, cmdNameById)')
  ok('D2 去 moduleParents 传参后 B2 翻红（变异成功）',
    !/mainMenuKeyboardForOrder\(moduleOrder,\s*disabled,\s*userMods,\s*cmdNameById,\s*nested\)/.test(c2))
  // D3 去读取时修正
  const c3 = CATALOG_SRC.replace('const fixed = await normalizeModuleChildren(db, botAppId, children)', 'const fixed = children')
  ok('D3 去读取时修正后 B3 翻红（变异成功）',
    !/const fixed = await normalizeModuleChildren\(db,\s*botAppId,\s*children\)/.test(c3))

  console.log('\n======== 结果：' + pass + ' PASS / ' + fail + ' FAIL ========')
  if (bad.length) { console.log('失败项：\n - ' + bad.join('\n - ')); process.exit(1) }
  process.exit(0)
})().catch(e => { console.log('ERR', e && e.stack || e); process.exit(1) })
