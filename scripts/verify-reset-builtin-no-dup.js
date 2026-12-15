'use strict'
/**
 * 「恢复默认」后一级菜单按钮上面有、下面一级模板库也有的重复守卫（真跑 + 变异翻红）
 * ─────────────────────────────────────────────────────────────────────────
 * 需求（用户反馈）：点击「恢复默认」后，一级菜单按钮在上方九宫格有了，
 * 下方「一级模板库」也有同一批 → 重复。要求消除重复。
 *
 * 根因：
 *   1. 前端 resetBuiltin 成功后只 loadCatalog() 重拉九宫格，没 loadModuleTemplates()
 *      重拉模板库 → 下方仍显示恢复前的旧卡（stale 状态）。
 *   2. 后端 command/reset_builtin 重置了模块开关 / 禁用集合 / 节点银行，但没清
 *      bot_module_templates 里由内置模块「存为一级模板」产生的副本
 *      （sourceType='builtin'）→ 即使刷新也残留。
 *
 * 校验：
 *   A. 后端真跑（new Function 载 commands.js + mock coll）：恢复默认后
 *      builtin 副本被清除，standby / user-module / custom-command 模板保留；
 *      disabledModules 清空、模块全启用、nodeBank 清空。
 *   B. 前端源码契约：resetBuiltin 同调 loadCatalog + loadModuleTemplates。
 *   C. 变异翻红：删掉后端 deleteMany(builtin) → 残留重复；前端去掉 loadModuleTemplates → stale。
 *
 * 运行：node scripts/verify-reset-builtin-no-dup.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const CMDS_JS = fs.readFileSync(path.join(ROOT, 'server/src/actions/commands.js'), 'utf8')
const TSX = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx'), 'utf8')

let pass = 0, fail = 0, mutations = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

function matchDoc(d, q) {
  if (!q || typeof q !== 'object') return true
  for (const k in q) if (Object.prototype.hasOwnProperty.call(q, k) && String(d[k]) !== String(q[k])) return false
  return true
}
function makeStore(seed) {
  const data = seed || {}
  const col = (name) => {
    if (!data[name]) data[name] = []
    const arr = data[name]
    return {
      insertOne(doc) { const d = Object.assign({ _id: 'id' + Math.random().toString(36).slice(2) }, doc); arr.push(d); return { insertedId: d._id } },
      findOne(q) { return arr.find(d => matchDoc(d, q)) || null },
      find(q) { const r = arr.filter(d => matchDoc(d, q)); return { toArray: () => r.map(x => x) } },
      updateOne(q, upd, opts) {
        const idx = arr.findIndex(d => matchDoc(d, q))
        if (idx < 0) { if (opts && opts.upsert) { arr.push(Object.assign({}, q, (upd && upd.$set) || {})) } return { matchedCount: 0, modifiedCount: 0 } }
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
  return { handlers }
}
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

const OWNER = 'u1', BOT = 'bot1'
function seedStore() {
  return {
    bot_module_templates: [
      { ownerUserId: OWNER, botAppId: BOT, id: 'tpl_builtin_dup', sourceType: 'builtin', sourceId: 'menu_community', name: '🏘️ 同城助手' },
      { ownerUserId: OWNER, botAppId: BOT, id: 'tpl_standby', sourceType: 'standby', sourceId: 'menu_hot_words', name: '热词趋势' },
      { ownerUserId: OWNER, botAppId: BOT, id: 'tpl_user', sourceType: 'user-module', sourceId: 'my_mod', name: '我的模块' },
      { ownerUserId: OWNER, botAppId: BOT, id: 'tpl_cc', sourceType: 'custom-command', sourceId: 'foo', name: '自定义' }
    ],
    bot_config: [
      { ownerUserId: OWNER, botAppId: BOT, type: 'modules_override', moduleEnabled: { menu_community: false } },
      { ownerUserId: OWNER, botAppId: BOT, type: 'command_order_override', disabledModules: ['menu_community'], moduleOrder: [], order: {} }
    ],
    custom_commands: [
      { ownerUserId: OWNER, botAppId: BOT, id: 'cc_banked', name: 'x', banked: true, enabled: false },
      { ownerUserId: OWNER, botAppId: BOT, id: 'cc_tomb', name: 'y', builtinTombstone: true }
    ]
  }
}

async function runBackend(commandsSrc, label) {
  const store = makeStore(seedStore())
  const { handlers } = loadCmds(commandsSrc)
  const user = { uid: OWNER, botAppId: BOT }
  const coll = store.col
  const call = async (action, payload) => handlers[action]({ payload, user, coll })

  const res = await call('command/reset_builtin', {})
  const tpls = store.data.bot_module_templates
  const tpl = await call('command/list_module_templates', {})
  const orderRow = store.data.bot_config.find(d => d.type === 'command_order_override')
  const modRow = store.data.bot_config.find(d => d.type === 'modules_override')
  const ccs = store.data.custom_commands

  if (label) {
    ok(label + '：reset 成功', res && res.ok, res)
    ok(label + '：builtin 模板副本被清除', !tpls.some(x => x.sourceType === 'builtin'), tpls.map(x => x.sourceType))
    ok(label + '：standby/user-module/custom-command 模板保留',
      ['standby', 'user-module', 'custom-command'].every(st => tpls.some(x => x.sourceType === st)),
      tpls.map(x => x.sourceType))
    ok(label + '：list_module_templates 不再返回重复内置模块',
      !(tpl.data.userTemplates || []).some(x => x.sourceId === 'menu_community'),
      tpl.data && tpl.data.userTemplates)
  }
  return { res, tpls, tpl, orderRow, modRow, ccs, store }
}

async function runA() {
  section('A. 后端真跑：恢复默认消除模板库重复')
  const r = await runBackend(CMDS_JS, '后端')
  ok('disabledModules 清空', Array.isArray(r.orderRow.disabledModules) && r.orderRow.disabledModules.length === 0, r.orderRow.disabledModules)
  ok('模块全启用（menu_community 不再 false）', r.modRow.moduleEnabled.menu_community !== false, r.modRow.moduleEnabled)
  ok('banked 按钮复位', !r.ccs.some(c => c.banked === true), r.ccs)
  ok('停用工墓碑行删除', !r.ccs.some(c => c.builtinTombstone === true), r.ccs)
  ok('返回 tplRemoved 计数', r.res.data && typeof r.res.data.tplRemoved === 'number', r.res.data)
}

function runB() {
  section('B. 前端源码契约：resetBuiltin 同源同刷')
  const i = TSX.indexOf('async resetBuiltin()')
  ok('找到 resetBuiltin 方法', i >= 0)
  const body = TSX.slice(i, TSX.indexOf('\n  }', i) + 4)
  ok('resetBuiltin 调 loadCatalog（刷九宫格）', /loadCatalog\(\)/.test(body), body)
  ok('resetBuiltin 调 loadModuleTemplates（刷模板库）', /loadModuleTemplates\(\)/.test(body), body)
}

async function runC() {
  section('C. 变异翻红')
  // M1: 去掉后端 deleteMany(builtin) 清理 → builtin 副本残留
  const m1Anchor = "    const tplRemoved = await coll('bot_module_templates').deleteMany({ ...s, sourceType: 'builtin' })"
  const m1src = replaceOnce(CMDS_JS, m1Anchor, "    const tplRemoved = { deletedCount: 0 }", 'M1')
  let m1red = false
  try {
    const store = makeStore(seedStore())
    const { handlers } = loadCmds(m1src)
    await handlers['command/reset_builtin']({ payload: {}, user: { uid: OWNER, botAppId: BOT }, coll: store.col })
    m1red = store.data.bot_module_templates.some(x => x.sourceType === 'builtin')
  } catch (e) { m1red = true }
  ok('M1 去掉后端 builtin 清理 → 副本残留翻红', m1red)
  mutations++

  // M2: 前端去掉 loadModuleTemplates → stale 翻红（用带「已恢复默认」的唯一锚点）
  const m2Anchor = "this.showResult('已恢复默认', 'success', [res.message]); this.loadCatalog(); this.loadModuleTemplates()"
  const m2src = replaceOnce(TSX, m2Anchor, "this.showResult('已恢复默认', 'success', [res.message]); this.loadCatalog()", 'M2')
  const m2i = m2src.indexOf('async resetBuiltin()')
  const m2body = m2src.slice(m2i, m2src.indexOf('\n  }', m2i) + 4)
  ok('M2 前端去掉 loadModuleTemplates → stale 翻红', !/loadModuleTemplates\(\)/.test(m2body))
  mutations++
}

;(async () => {
  await runA()
  runB()
  await runC()
  console.log('\n════════════════════════════════════')
  console.log(`  通过 ${pass} / 失败 ${fail} / 变异 ${mutations}`)
  console.log('════════════════════════════════════')
  if (fail) { console.log('失败项: ' + bad.join(' | ')); process.exit(1) }
  console.log('ALL GREEN')
})().catch(e => { console.error(e); process.exit(1) })
