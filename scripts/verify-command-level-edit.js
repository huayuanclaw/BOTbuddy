'use strict'
/**
 * 命令库「一级命令可编辑 + 群工具为一级按钮」守卫（真跑 + 变异翻红）
 * ─────────────────────────────────────────────────────────────────────────
 * 用户截图反馈两处：
 *   ① 一级菜单里的命令「改了保存不了」——改内容第二次保存 409「已存在」；改名生成
 *      一条新记录、旧的内置行不消失，看起来像没改。
 *   ② 群聊助手节点里「群工具」显示为二级、且上级=自己 → 应是一级按钮。
 *
 * 修复：
 *   · 种子 commandLibrary.js：L1 主钮命名覆盖表 L1_NAME_OVERRIDE 把「群工具」定为
 *     一级名；collectMenuButtons 的 L2 循环跳过自引用分类（top===cmd 且命中覆盖表），
 *     消除「上级=自己」的重复 L2。
 *   · 后端 command/add：payload.upsert 同名就地更新（不再 409）；applyRename 在改名时
 *     停用旧名覆盖 + 把旧名并入新记录 aliases（QQ 旧口令仍可用）。
 *   · 前端 saveCmd/openEditor：记录 editingName，改名传 disableOldName；内置覆盖一律 upsert。
 *
 * 校验：
 *   A. 种子结构：群工具 L1 唯一、无自引用 L2、每节点恰好 1 条 L1、总数守恒。
 *   B. command/add 真跑：upsert 重复保存就地更新不 409；改名停用旧名 + 别名继承；
 *      普通新增（无 upsert）同名仍 409；scope 隔离。
 *   C. 前端源码契约：openEditor 记 editingName、saveCmd 传 upsert/disableOldName。
 *   D. 变异翻红：去掉 L1 覆盖 → 群工具退回菜单 群工具；L2 不去重 → 自引用复活；
 *      后端去 upsert → 重复保存 409；去 applyRename → 旧名不停用。
 *
 * 运行：node scripts/verify-command-level-edit.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const LIB_PATH = path.join(ROOT, 'server/src/data/commandLibrary.js')
const CMDS_PATH = path.join(ROOT, 'server/src/actions/commands.js')
const TSX_PATH = path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx')

const libSrc = fs.readFileSync(LIB_PATH, 'utf8')
const cmdsSrc = fs.readFileSync(CMDS_PATH, 'utf8')
const tsxSrc = fs.readFileSync(TSX_PATH, 'utf8')

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function eq(a, b, name) { ok(name, a === b, { got: a, expect: b }) }
function section(t) { console.log('\n=== ' + t + ' ===') }

function loadModule(file, src) {
  const baseDir = path.dirname(file)
  const req = (id) => (id.charAt(0) === '.') ? require(path.resolve(baseDir, id)) : require(id)
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', src)(
    req, mod, mod.exports, file, baseDir)
  return mod.exports
}
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

function md(d, q) {
  if (!q) return true
  for (const k in q) if (Object.prototype.hasOwnProperty.call(q, k) && String(d[k]) !== String(q[k])) return false
  return true
}
function makeStore(seed) {
  const data = seed || {}
  const col = (name) => {
    if (!data[name]) data[name] = []
    const arr = data[name]
    const cp = (x) => JSON.parse(JSON.stringify(x))
    return {
      insertOne(doc) { arr.push(cp(doc)); return { insertedId: 1 } },
      findOne(q) { const r = arr.find(d => md(d, q)); return r ? cp(r) : null },
      find(q) { return { toArray: async () => arr.filter(d => md(d, q)).map(cp) } },
      updateOne(q, upd) { const i = arr.findIndex(d => md(d, q)); if (i >= 0 && upd && upd.$set) Object.assign(arr[i], upd.$set); return { matchedCount: i >= 0 ? 1 : 0 } },
      updateMany(q, upd) { let n = 0; for (const d of arr) if (md(d, q)) { if (upd && upd.$set) Object.assign(d, upd.$set); n++ } return { matchedCount: n } },
      deleteOne(q) { const i = arr.findIndex(d => md(d, q)); if (i >= 0) { arr.splice(i, 1); return { deletedCount: 1 } } return { deletedCount: 0 } },
      deleteMany(q) { const b = arr.length; for (let i = arr.length - 1; i >= 0; i--) if (md(arr[i], q)) arr.splice(i, 1); return { deletedCount: b - arr.length } }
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
  return handlers
}
const USER = { uid: 'u1', botAppId: 'bot1' }
const S = { ownerUserId: 'u1', botAppId: 'bot1' }
const BASE = { module: 'menu_group_tools', parent: '', aliases: [], description: '', usage: '', adminLevel: 0, enabled: true, keyboard: null }

// ════════════════════════════════════════════════════════════════════════
section('A. 种子结构：群工具一级 + 无自引用 L2')
{
  const lib = loadModule(LIB_PATH, libSrc)
  const mods = lib.buildBuiltinModules()
  const gt = mods.find(m => m.id === 'menu_group_tools')
  ok('menu_group_tools 模块存在', !!gt)
  const l1 = (gt.commands || []).filter(c => c.level === 1)
  eq(l1.length, 1, '群聊助手恰好 1 条 L1 主钮')
  eq(l1[0] && l1[0].name, '群工具', 'L1 主钮名=群工具（与 QQ 真实命令名对齐）')
  eq(l1[0] && l1[0].parent, '', 'L1 主钮无上级')
  const selfRef = (gt.commands || []).filter(c => Number(c.level) === 2 && c.parent === c.name)
  eq(selfRef.length, 0, '无「上级=自己」的自引用 L2（群工具重复分类页已去重）')
  const dupGt = (gt.commands || []).filter(c => c.name === '群工具')
  eq(dupGt.length, 1, '「群工具」在节点里只出现 1 次')
  // 每个节点仍恰好 1 条 L1（结构守卫不被破坏）
  let badNodes = []
  for (const m of mods) if ((m.commands || []).filter(c => c.level === 1).length !== 1) badNodes.push(m.id)
  eq(badNodes.length, 0, '15 个节点每个仍恰好 1 条 L1', badNodes)
  ok('L1_NAME_OVERRIDE 真源显式声明群工具', /L1_NAME_OVERRIDE[\s\S]{0,80}'群工具'/.test(libSrc))
  ok('L2 循环按自引用+覆盖表去重', /top === cmd && Object\.prototype\.hasOwnProperty\.call\(L1_NAME_OVERRIDE, cmd\)/.test(libSrc))
}

// ════════════════════════════════════════════════════════════════════════
section('B. command/add 真跑：upsert + 改名')
async function runB() {
  const handlers = loadCmds(cmdsSrc)
  const add = handlers['command/add']
  ok('command/add 已注册', typeof add === 'function')

  // B1 重复保存就地更新，不 409
  const st1 = makeStore({ custom_commands: [] })
  const c1 = (p) => add({ payload: p, user: USER, coll: st1.col })
  let r = await c1({ ...BASE, name: '群工具', reply: '内容v1', upsert: true })
  ok('B1 首次 upsert 成功', r.ok === true, r)
  r = await c1({ ...BASE, name: '群工具', reply: '内容v2', upsert: true })
  ok('B1 重复 upsert 不 409', r.ok === true && r.code !== 409, r)
  const rows1 = st1.data.custom_commands.filter(d => d.name === '群工具')
  eq(rows1.length, 1, 'B1 重复保存后只有 1 条记录')
  eq(rows1[0] && rows1[0].reply, '内容v2', 'B1 内容更新为最新值')

  // B2 无 upsert 的同名仍 409（普通新增语义不变）
  const st2 = makeStore({ custom_commands: [{ ...S, id: 'cc1', name: '已存在', reply: 'x' }] })
  r = await add({ payload: { ...BASE, name: '已存在', reply: 'y' }, user: USER, coll: st2.col })
  ok('B2 普通新增同名仍 409', r.ok === false && r.code === 409, r)

  // B3 改名：旧名停用 + 新名继承旧名为别名
  const st3 = makeStore({ custom_commands: [] })
  const c3 = (p) => add({ payload: p, user: USER, coll: st3.col })
  r = await c3({ ...BASE, name: '群工具新版', reply: '新内容', aliases: [], upsert: true, disableOldName: '群工具' })
  ok('B3 改名保存成功', r.ok === true, r)
  const old = st3.data.custom_commands.find(d => d.name === '群工具')
  const nw = st3.data.custom_commands.find(d => d.name === '群工具新版')
  ok('B3 旧名被停用（enabled=false）', !!old && old.enabled === false, old)
  ok('B3 新名有正确回复', !!nw && nw.reply === '新内容', nw)
  ok('B3 旧名并入新记录别名（QQ 旧口令仍可用）', !!nw && (nw.aliases || []).indexOf('群工具') >= 0, nw && nw.aliases)

  // B4 scope 隔离：改名不碰别的 bot 的记录
  const st4 = makeStore({ custom_commands: [{ ...S, ownerUserId: 'other', botAppId: 'bot2', id: 'cc_other', name: '群工具', reply: '别人的' }] })
  r = await add({ payload: { ...BASE, name: '群工具新版', reply: '我的', aliases: [], upsert: true, disableOldName: '群工具' }, user: USER, coll: st4.col })
  ok('B4 改名成功', r.ok === true, r)
  const other = st4.data.custom_commands.find(d => d.id === 'cc_other')
  ok('B4 不修改其它 bot 的同名记录', other && other.enabled !== false && other.reply === '别人的', other)

  // B5 二次编辑真跑：command/update 按 id 就地改，不查重名
  const st5 = makeStore({ custom_commands: [{ ...S, id: 'cc5', name: '我的命令', reply: '旧内容' }] })
  const upd = handlers['command/update']
  ok('command/update 已注册', typeof upd === 'function')
  r = await upd({ payload: { ...BASE, id: 'cc5', name: '我的命令', reply: '新内容' }, user: USER, coll: st5.col })
  ok('B5 已存命令二次保存就地更新不 409', r.ok === true, r)
  eq(st5.data.custom_commands.length, 1, 'B5 二次保存后仍只有 1 条记录')
  eq(st5.data.custom_commands[0] && st5.data.custom_commands[0].reply, '新内容', 'B5 内容更新为最新值')
}

// ════════════════════════════════════════════════════════════════════════
section('C. 前端源码契约')
{
  ok('C1 openEditor 记录 editingName', /editingName:\s*String\(found\.name/.test(tsxSrc))
  ok('C2 data 初始化有 editingName', /editingName:\s*''/.test(tsxSrc))
  ok('C3 saveCmd 传 disableOldName', /disableOldName:\s*oldName/.test(tsxSrc))
  ok('C4 内置覆盖一律 upsert', /isBuiltinOverride\)\s*payload\.upsert\s*=\s*true/.test(tsxSrc))
  ok('C5 改名检测 oldName!==newName', /oldName\s*!==\s*newName/.test(tsxSrc))
  ok('C6 未改名的已存命令走 command/update（不重复 add 撞 409）',
    /else\s*\{\s*payload\.id\s*=\s*this\.data\.editingId;\s*action\s*=\s*'command\/update'\s*\}/.test(tsxSrc))
  // C7-C9 继承物化标记链（2026-11-19「菜谱分类」截胡事故）：三层都要在。
  const replySrc = require('fs').readFileSync(path.join(ROOT, 'server/src/replyCatalog.js'), 'utf8')
  const cmdsSrc2 = require('fs').readFileSync(path.join(ROOT, 'server/src/actions/commands.js'), 'utf8')
  ok('C7 桌面 saveCmd：继承未改动 → payload.refInherited=true',
    /refInherited:\s*replyUntouched/.test(tsxSrc))
  ok('C8 QQ ① 模板链：refInherited 行让位动态接管链',
    /cc\.refInherited\s*===\s*true\)\s*return null/.test(replySrc))
  ok('C9 后端 add/update 透传 refInherited（用户改文本后可清除标记）',
    /refInherited:\s*payload\.refInherited\s*===\s*true/.test(cmdsSrc2) &&
    /'keyboard',\s*'parent',\s*'refInherited'\]/.test(cmdsSrc2))
}

// ════════════════════════════════════════════════════════════════════════
section('D. 变异翻红')
async function runD() {
  // D1 去掉 L1 覆盖 → 群工具退回 菜单 群工具
  const mLib1 = replaceOnce(libSrc, "  '群工具': '群工具'\n}", '}', 'D1')
  const gt1 = loadModule(LIB_PATH, mLib1).buildBuiltinModules().find(m => m.id === 'menu_group_tools')
  const l1n = (gt1.commands.find(c => c.level === 1) || {}).name
  ok('D1 去掉覆盖 → L1 退回「菜单 群工具」（翻红）', l1n === '菜单 群工具', l1n)

  // D2 L2 不去重 → 自引用 L2 复活（在 collectMenuButtons 层断言，那里最直接）
  const mLib2 = replaceOnce(libSrc,
    "    if (top === cmd && Object.prototype.hasOwnProperty.call(L1_NAME_OVERRIDE, cmd)) continue\n", '', 'D2')
  const raw2 = loadModule(LIB_PATH, mLib2).collectMenuButtons()
  const sr = raw2.filter(c => Number(c.level) === 2 && c.name === '群工具' && c.parent === '群工具')
  ok('D2 去掉去重 → 自引用 L2「群工具」复活（翻红）', sr.length === 1, sr.length)

  // D3 后端去 upsert → 重复保存 409
  const mCmds3 = replaceOnce(cmdsSrc, 'if (dup && payload.upsert === true) {', 'if (false) {', 'D3')
  const h3 = loadCmds(mCmds3)['command/add']
  const st3 = makeStore({ custom_commands: [] })
  await h3({ payload: { ...BASE, name: 'X', reply: '1', upsert: true }, user: USER, coll: st3.col })
  const r3 = await h3({ payload: { ...BASE, name: 'X', reply: '2', upsert: true }, user: USER, coll: st3.col })
  ok('D3 去掉 upsert → 重复保存 409（翻红）', r3.ok === false && r3.code === 409, r3)

  // D4 后端去 applyRename 改名调用 → 旧名不停用
  const mCmds4 = cmdsSrc.replace('await applyRename(coll, user, { id, name, module: payload.module || \'custom\' }, payload, name)', '')
  ok('D4 变异锚点命中', mCmds4 !== cmdsSrc)
  const h4 = loadCmds(mCmds4)['command/add']
  const st4 = makeStore({ custom_commands: [] })
  await h4({ payload: { ...BASE, name: '新名', reply: 'x', aliases: [], upsert: true, disableOldName: '旧名' }, user: USER, coll: st4.col })
  const old4 = st4.data.custom_commands.find(d => d.name === '旧名')
  ok('D4 去掉改名收尾 → 旧名不停用（翻红）', !old4 || old4.enabled !== false, old4)
}

// ════════════════════════════════════════════════════════════════════════
section('E. saveCmd 真跑：新增 → 二次编辑不再 409')
function extractSaveCmd(src) {
  const start = src.indexOf('async saveCmd(')
  if (start < 0) return null
  const open = src.indexOf('{', start)
  let depth = 0, i = open
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (!depth) break }
  }
  return src.slice(open + 1, i)
    .replace(/: any/g, '').replace(/ as any/g, '')
}
function runSaveCmd(src, data, responder) {
  const body = extractSaveCmd(src)
  if (!body) throw new Error('saveCmd body not found')
  const calls = []
  const callAuto = async (action, payload, label) => {
    calls.push({ action, payload, label })
    return responder ? responder(action, payload) : { ok: true }
  }
  const ctx = {
    data,
    setData(p) { Object.assign(this.data, p) },
    loadCatalog() {},
    showResult(t, type, lines) { this.result = { t, type, lines } },
    collectKeyboard() { return null },
    validateKeyboard() { return null }
  }
  const fn = new Function('callAuto', 'return async function saveCmd(){' + body + '}')(callAuto)
  return { calls, ctx, run: () => fn.call(ctx), get result() { return ctx.result } }
}
async function runE() {
  const form = { name: '我的命令', aliases: '', description: '', module: 'demo', parent: '', usage: '', reply: '新内容', enabled: true, adminLevelIdx: 0 }
  const baseData = () => ({
    form: { ...form }, levelFilter: 0, editingId: '', editingBuiltin: false, editingName: ''
  })
  // 后端同名 add 拒绝、update 放行的真实契约（command/add 的 dup 分支）
  const backendLike = (action, payload) => {
    if (action === 'command/add' && payload.name === '我的命令' && payload.upsert !== true) {
      return { ok: false, code: 409, message: '命令「' + payload.name + '」已存在' }
    }
    return { ok: true }
  }

  const fresh = runSaveCmd(tsxSrc, baseData(), backendLike)
  await fresh.run()
  ok('E1 新增保存走 command/add', fresh.calls[0] && fresh.calls[0].action === 'command/add', fresh.calls)

  const again = runSaveCmd(tsxSrc, { ...baseData(), editingId: 'cmd_1', editingName: '我的命令' }, backendLike)
  await again.run()
  ok('E2 二次编辑保存走 command/update 且带 id',
    again.calls[0] && again.calls[0].action === 'command/update' && again.calls[0].payload.id === 'cmd_1',
    again.calls)
  ok('E3 二次保存成功，不再 409「已存在」',
    !!again.result && again.result.t === '已保存', again.result)

  const renamed = runSaveCmd(tsxSrc, {
    ...baseData(), editingId: 'cmd_1', editingName: '旧名', form: { ...form, name: '我的命令' }
  }, backendLike)
  await renamed.run()
  ok('E4 改名仍走 add + upsert + disableOldName（旧口令不丢）',
    renamed.calls[0] && renamed.calls[0].action === 'command/add' &&
    renamed.calls[0].payload.upsert === true && renamed.calls[0].payload.disableOldName === '旧名',
    renamed.calls)

  const builtin = runSaveCmd(tsxSrc, {
    ...baseData(), editingId: 'seed_x', editingBuiltin: true, editingName: '内置名'
  }, backendLike)
  await builtin.run()
  ok('E5 内置命令覆盖仍走 add + upsert（零回归）',
    builtin.calls[0] && builtin.calls[0].action === 'command/add' && builtin.calls[0].payload.upsert === true,
    builtin.calls)

  // E6 变异翻红：回退成旧实现（只塞 id 不换 action）→ 二次保存撞 409
  const mutant = replaceOnce(tsxSrc,
    "else { payload.id = this.data.editingId; action = 'command/update' }",
    'else { payload.id = this.data.editingId }', 'E6')
  const bad = runSaveCmd(mutant, { ...baseData(), editingId: 'cmd_1', editingName: '我的命令' }, backendLike)
  await bad.run()
  // E7 继承内容未改动 → 不物化（reply 落空，正文由 QQ 动态链接管）
  // 2026-11-19 事故：编辑「菜谱分类」（contentRef 继承「菜谱大全」卡）原样保存，
  // 继承回复被物化成 custom_commands.reply（enabled:true）→ QQ ① 模板链最高优先级
  // 回静态父卡，「菜谱分类」真分类树卡与 9 颗一级分类按钮全被截胡。
  const INHERITED = '# 🍳 菜谱大全 — 在线检索\n（父卡全文 541 字）'
  const inhData = () => ({
    form: { ...form, name: '菜谱分类', reply: INHERITED },
    levelFilter: 0, editingId: 'seed_menu_recipe_菜谱分类', editingBuiltin: true, editingName: '菜谱分类',
    modules: [{ id: 'menu_recipe', commands: [
      { id: 'seed_menu_recipe_菜谱分类', name: '菜谱分类', reply: INHERITED, inheritedFrom: '菜谱大全' }
    ] }]
  })
  const inh = runSaveCmd(tsxSrc, inhData(), backendLike)
  await inh.run()
  ok('E7 继承回复未改动 → refInherited=true（QQ ① 链让位动态接管链，不截胡）',
    inh.calls[0] && inh.calls[0].payload.refInherited === true,
    inh.calls[0] && inh.calls[0].payload.refInherited)

  // E8 用户真的改了文本 → 标记去除，物化生效（自定义内容优先，铁律不变）
  const edited = runSaveCmd(tsxSrc, {
    ...inhData(), form: { ...form, name: '菜谱分类', reply: '我自己写的回复' }
  }, backendLike)
  await edited.run()
  ok('E8 继承回复被用户改动 → refInherited 去除（用户自定义优先）',
    edited.calls[0] && edited.calls[0].payload.refInherited === false &&
    edited.calls[0].payload.reply === '我自己写的回复',
    edited.calls[0] && edited.calls[0].payload)

  // E9 变异翻红：去掉未改动判定 → 继承内容被当用户自定义物化（截胡复发）
  const mutantE9 = replaceOnce(tsxSrc,
    "const replyUntouched = !!inheritedReply && String(f.reply || '') === inheritedReply",
    "const replyUntouched = false /* 变异 */", 'E9')
  const badE9 = runSaveCmd(mutantE9, inhData(), backendLike)
  await badE9.run()
  ok('E9 去掉未改动判定 → refInherited 丢失、继承回复被物化（翻红）',
    !!badE9.calls[0] && badE9.calls[0].payload.refInherited === false &&
    badE9.calls[0].payload.reply === INHERITED,
    badE9.calls[0] && badE9.calls[0].payload.refInherited)
}

;(async () => {
  await runB()
  await runD()
  await runE()
  console.log('\n守卫结果：PASS=' + pass + '  FAIL=' + fail)
  if (fail) { console.log('失败项：'); for (const b of bad) console.log('  - ' + b); process.exit(1) }
})().catch(e => { console.error('守卫异常:', e.stack); process.exit(1) })
