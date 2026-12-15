'use strict'
/**
 * 11-19 双修复守卫：① QQ 花园子菜单自指按钮；② 软件菜单视图键盘投影页 ↑↓ 失效。
 *
 * ① 真库有自定义入口 cmd_mwjymyp88nf3（name=花园助手 / parent='' / builtin=false / kb）。
 *    gardenSubmenu.loadSeedCards 剔除种子自引用卡片，但 project 的 added 分支把它复活：
 *    data 未设 → cardData() 落 CARD_TO_DATA['花园助手']='菜单 花园助手' → 🔹 自指钮。
 *    判据：cardData(c) === CARD_TO_DATA[ROOT_PARENT] 的自定义命令不进二级卡片。
 *
 * ② 花园助手二级卡片来自入口命令 keyboard 投影，顺序真源是按钮数组；旧 moveTreeNode
 *    只改 command/reorder 的 order（parent 建树才读），投影视图纹丝不动。判据：
 *    buildKeyboardChildren 节点带 kbSourceId/kbData；moveTreeNode 遇可写来源（builtin=false）
 *    走 reorderKeyboardButtons 重排键盘并 command/update 保存，非可写来源回退 order 路径。
 *
 * 运行：node scripts/verify-garden-selfref-and-reorder.js
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const TSX = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx'), 'utf8').replace(/\r\n/g, '\n')
const GSRC = fs.readFileSync(path.join(ROOT, 'server/src/gardenSubmenu.js'), 'utf8')

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 400))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
function grab(src, name) {
  const i = src.indexOf('function ' + name + '(')
  if (i < 0) throw new Error('函数未找到: ' + name)
  let d = 0, st = false, j = i
  for (; j < src.length; j++) {
    if (src[j] === '{') { d++; st = true }
    else if (src[j] === '}') { d--; if (st && d === 0) { j++; break } }
  }
  return src.slice(i, j)
}
const esbuild = require(path.join(ROOT, 'desktop/node_modules/esbuild'))
function loadFns(src) {
  const NAMES = ['keyboardRowsOf', 'keyboardButtonsOf', 'reorderKeyboardButtons']
  let code = NAMES.map(n => grab(src, n)).join('\n') + '\nreturn {' + NAMES.join(',') + '}'
  const js = esbuild.transformSync(code, { loader: 'ts', format: 'cjs' }).code
  return new Function(js)()
}
const F = loadFns(TSX)

function keyboard(rows) {
  return { content: { rows: rows.map(r => ({ buttons: r.map((label, i) => ({
    id: 'btn_' + i, render_data: { label }, action: { data: label, type: 2, enter: true }
  })) })) } }
}

section('A 源码契约')
ok('A1 gardenSubmenu 有入口自指跳过判据',
  /cardData\(c\) === CARD_TO_DATA\[ROOT_PARENT\]/.test(GSRC))
ok('A2 buildKeyboardChildren 节点带 kbSourceId / kbData',
  /kbSourceId:\s*String\(\(cmd && cmd\.id\)/.test(TSX) && /kbData:\s*String\(bt\.data/.test(TSX))
ok('A3 ↑↓ dataset 带 kbsource / kbdata',
  /data-kbsource=\{selNode\.kbSourceId \|\| ''\}/.test(TSX) && /data-kbdata=\{selNode\.kbData \|\| ''\}/.test(TSX))
ok('A4 moveTreeNode 可写来源走 keyboard 重排分支',
  /kbOwner && kbData[\s\S]{0,160}reorderKeyboardButtons/.test(TSX))
ok('A5 键盘重排分支用 command/update 保存 keyboard',
  /reorderKeyboardButtons\(kbOwner\.keyboard, kbData, dir\)[\s\S]{0,260}command\/update'/.test(TSX))

section('B 键盘重排纯函数真跑')
const kb6 = keyboard([['🌻 花园游戏', '🌿 我的花园'], ['🎯 趣味测试', '🌸 花卉知识'], ['☁ 天气资讯', '📖 使用说明']])
const flat = (k) => F.keyboardButtonsOf(k).map(b => b.data)
ok('B1 下移首钮：与第 2 钮交换、其余不动',
  JSON.stringify(flat(F.reorderKeyboardButtons(kb6, '🌻 花园游戏', 1).kb)) ===
  JSON.stringify(['🌿 我的花园', '🌻 花园游戏', '🎯 趣味测试', '🌸 花卉知识', '☁ 天气资讯', '📖 使用说明']))
ok('B2 上移末钮：与倒数第 2 钮交换',
  JSON.stringify(flat(F.reorderKeyboardButtons(kb6, '📖 使用说明', -1).kb)) ===
  JSON.stringify(['🌻 花园游戏', '🌿 我的花园', '🎯 趣味测试', '🌸 花卉知识', '📖 使用说明', '☁ 天气资讯']))
ok('B3 首钮上移 / 末钮下移：ok=false（无操作）',
  F.reorderKeyboardButtons(kb6, '🌻 花园游戏', -1).ok === false &&
  F.reorderKeyboardButtons(kb6, '📖 使用说明', 1).ok === false)
ok('B4 不存在的按钮：ok=false', F.reorderKeyboardButtons(kb6, '不存在', 1).ok === false)
ok('B5 原键盘不被就地修改（先深拷贝）',
  JSON.stringify(flat(kb6)) === JSON.stringify(['🌻 花园游戏', '🌿 我的花园', '🎯 趣味测试', '🌸 花卉知识', '☁ 天气资讯', '📖 使用说明']))
ok('B6 空键盘：ok=false', F.reorderKeyboardButtons(null, 'x', 1).ok === false)
ok('B7 简化格式 rows=[[btn,btn]] 同样可重排',
  (() => {
    const simp = { rows: [[{ label: 'A', data: 'A' }, { label: 'B', data: 'B' }]] }
    const r = F.reorderKeyboardButtons(simp, 'A', 1)
    return r.ok && r.kb.rows[0][0].data === 'B' && r.kb.rows[0][1].data === 'A'
  })())

section('C gardenSubmenu.project 纯逻辑真跑')
const G = require(path.join(ROOT, 'server/src/gardenSubmenu.js'))
const baseKb = keyboard([['返回', '帮助']])
const customsWithEntry = [
  // 真库形态：自定义入口，parent=''、无 label、无 data（触发自指的根因）
  { id: 'cmd_mwjymyp88nf3', name: '花园助手', parent: '', module: 'menu_garden', enabled: true, keyboard: kb6 },
  { id: 'cmd_mwk4qcogj7u5', name: '菜单 我的花园', parent: '花园助手', module: 'menu_garden', enabled: true }
]
const outKb = G.project(baseKb, null, customsWithEntry, null)
const datas = outKb.content.rows.flatMap(r => r.buttons || []).map(b => b.action.data)
ok('C1 自定义入口不产生自指钮 data=菜单 花园助手', !datas.includes('菜单 花园助手'), datas)
ok('C2 正常功能钮仍在（花园游戏 / 我的花园）',
  datas.includes('菜单 花园游戏') && datas.includes('菜单 我的花园'), datas)
ok('C3 末位仍是返回主菜单', datas[datas.length - 1] === '帮助', datas)

const db = require(path.join(ROOT, 'server/src/db.js'))
const A = require(path.join(ROOT, 'server/src/actions'))
;(async () => {
  try {
    await db.connect()
    const user = { uid: 'u_c95eb3c63c35d743', botAppId: '1903406947' }
    const r = await A.dispatch('command/list', { user, payload: {}, coll: db.collection })
    const mg = (r.data.modules || []).find(m => m.id === 'menu_garden')
    const customs = (mg.commands || []).filter(c => c.builtin === false)
    const realKb = G.project(baseKb, null, customs, null)
    const realDatas = realKb.content.rows.flatMap(x => x.buttons || []).map(b => b.action.data)
    section('D 真库出口')
    ok('D1 真库自定义入口不自指', !realDatas.includes('菜单 花园助手'), realDatas)
    ok('D2 真库正常功能钮仍在', realDatas.includes('菜单 花园游戏'), realDatas)

    section('E 变异翻红')
    // E1 去掉自指跳过判据 → 自指钮回归
    const srcE1 = replaceOnce(GSRC, 'if (cardData(c) === CARD_TO_DATA[ROOT_PARENT]) continue\n', '', 'E1 去自指判据')
    const mutFile = path.join(ROOT, 'server/src/.__mut_gardenSubmenu.js')
    fs.writeFileSync(mutFile, srcE1)
    let G1
    try { G1 = require(mutFile) } finally { fs.unlinkSync(mutFile) }
    const e1Datas = G1.project(baseKb, null, customsWithEntry, null).content.rows.flatMap(x => x.buttons || []).map(b => b.action.data)
    ok('E1 去掉自指判据 → 🔹 自指钮回归（翻红）', e1Datas.includes('菜单 花园助手'), e1Datas)
    // E2 去掉深拷贝 → 原键盘被就地修改（变异翻红）
    const srcE2 = replaceOnce(TSX, 'const work = JSON.parse(JSON.stringify(kb || null))', 'const work = kb', 'E2 去深拷贝')
    const FE2 = loadFns(srcE2)
    const kbCopy = keyboard([['A', 'B']])
    FE2.reorderKeyboardButtons(kbCopy, 'A', 1)
    ok('E2 去掉深拷贝 → 原键盘被改（翻红）', F.keyboardButtonsOf(kbCopy).map(b => b.data)[0] === 'B')
  } catch (e) { ok('真库 / 变异执行', false, String(e && e.message || e)) }

  console.log('\n结果: 通过 ' + pass + ' / 失败 ' + fail + (bad.length ? '  失败项: ' + bad.join(' | ') : '  全部通过 ✅'))
  process.exit(fail ? 1 : 0)
})()
