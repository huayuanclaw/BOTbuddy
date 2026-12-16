'use strict'
/**
 * 小宠快捷入口守卫（2026-12-16）
 * 覆盖：设置页开关 + 悬浮球按钮 + 主进程可见性通道，三处共用同一真源。
 * 纯源码契约断言 + 变异翻红；不依赖 Electron / 网络。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const MAIN = fs.readFileSync(path.join(ROOT, 'desktop/electron/main.js'), 'utf8')
const PRELOAD = fs.readFileSync(path.join(ROOT, 'desktop/electron/preload.js'), 'utf8')
const SET = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/settings/Settings.page.tsx'), 'utf8')
const ORB = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/orb/Orb.page.tsx'), 'utf8')
const ORBCSS = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/orb/orb.css'), 'utf8')

let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('  ✓ ' + name + (detail ? '  ' + detail : '')) }
  else { fail++; console.log('  ✗ ' + name + (detail ? '  ' + detail : '')) }
}

// 截取某个 ipcMain.handle 块（从声明到下一个 ipcMain.handle / 区块注释）
function handlerOf(channel, src) {
  const re = new RegExp("ipcMain\\.handle\\('" + channel.replace(/\//g, '\\/') + "'[\\s\\S]*?(?=\\nipcMain\\.handle\\(|\\n// ──|\\napp\\.on\\()")
  const m = (src || MAIN).match(re)
  return m ? m[0] : ''
}

console.log('\nA. 主进程可见性通道')
const hVisible = handlerOf('pet/visible')
const hShow = handlerOf('pet/show')
ok('A1 pet/visible 已注册且走 deskGuard', /^ipcMain\.handle\('pet\/visible'[\s\S]*deskGuard\(event\)/.test(hVisible))
ok('A2 pet/visible 真读 pet-state 的 visible（非硬编码）', /readPet\(\)[\s\S]*loaded\.data\.visible/.test(hVisible))
ok('A3 pet/show 已注册且走 deskGuard', /^ipcMain\.handle\('pet\/show'[\s\S]*deskGuard\(event\)/.test(hShow))
ok('A4 pet/show 复用 applyPetVisible（与托盘同源，不另起状态）',
  /applyPetVisible\(visible\)/.test(hShow) && MAIN.indexOf('显示 / 隐藏机器人小宠') >= 0)
ok('A5 pet/show 写入失败回传失败态且回执可见性反转（不假成功）',
  /if \(!saved\.ok\) return \{ ok: false[\s\S]*visible: !visible \}/.test(hShow))
ok('A6 pet/show 成功回执取写盘后的真值', /return \{ ok: true, visible: !!saved\.data\.visible \}/.test(hShow))
ok('A7 新通道与 pet/* 隔离：可见性通道不用 petGuard，动作通道才用',
  hVisible.indexOf('petGuard') < 0 && hShow.indexOf('petGuard') < 0 &&
  /petGuard\(event\)/.test(handlerOf('pet/state')))

console.log('\nB. preload 暴露')
ok('B1 petVisible / petShow 已暴露', /petVisible:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('pet\/visible'\)/.test(PRELOAD) &&
  /petShow:\s*\(visible\)\s*=>\s*ipcRenderer\.invoke\('pet\/show', \{ visible: !!visible \}\)/.test(PRELOAD))

console.log('\nC. 设置页开关')
ok('C1 desk 数据含独立 petVisible 字段', /宠物|机器人小宠/.test(SET) && /petVisible:\s*false/.test(SET))
ok('C2 loadDesk 回读主进程真实可见性并写入 desk.petVisible',
  /api\.petVisible\(\)[\s\S]*pv && pv\.ok[\s\S]*petVisible = !!pv\.visible/.test(SET) &&
  /'desk\.petVisible': petVisible/.test(SET))
const togglePetBlock = SET.slice(SET.indexOf('async togglePet()'), SET.indexOf('// 视觉风格：'))
ok('C3 togglePet 走 pet/show，失败回读纠正',
  /async togglePet\(\)/.test(SET) && /api\.petShow\(next\)/.test(togglePetBlock) &&
  /this\.loadDesk\(\)/.test(togglePetBlock))
ok('C4 桌面增强卡片渲染小宠开关（data-key=pet，绑定 togglePet）',
  /data-key="pet"/.test(SET) && /onClick=\{ctx\.togglePet\}/.test(SET) &&
  /机器人小宠/.test(SET) && /aria-pressed=\{!!d\.desk\.petVisible\}/.test(SET))
const PET_SWITCH_TEXT = "d.desk.saving === 'pet' ? '设置中…' : (d.desk.petVisible ? '已显示' : '已隐藏')"
ok('C5 开关文案随真实状态（显示/隐藏）', SET.indexOf(PET_SWITCH_TEXT) >= 0)

console.log('\nD. 悬浮球快捷按钮')
ok('D1 回读 petVisible 真值', /a\.petVisible\(\)[\s\S]*r && r\.ok[\s\S]*setPetVisible\(!!r\.visible\)/.test(ORB))
ok('D2 togglePet 走 pet/show 且成功后才更新显示',
  /const togglePet = async \(\)/.test(ORB) && /a\.petShow\(next\)/.test(ORB) &&
  /if \(r && r\.ok\) setPetVisible\(!!r\.visible\)/.test(ORB))
ok('D3 快捷区有小宠按钮，文案随状态且带选中态',
  /onClick=\{togglePet\}/.test(ORB) && /petVisible \? '隐藏小宠' : '显示小宠'/.test(ORB) &&
  /orb-shortcut' \+\ \(petVisible \? ' on'/.test(ORB) && /\.orb-shortcut\.on/.test(ORBCSS))

console.log('\nE. 变异翻红（改坏源码，对应断言必须失败）')
function mutant(label, src, from, to, check) {
  if (src.indexOf(from) < 0) { ok(label, false, '锚点未找到'); return }
  ok(label, check(src.replace(from, to)) === false)
}
mutant('E1 去掉 pet/visible 的 deskGuard 后 A1 应失败', MAIN,
  "ipcMain.handle('pet/visible', async (event) => {\n  if (!deskGuard(event)) return { ok: false, reason: '非法调用来源' }",
  "ipcMain.handle('pet/visible', async (event) => {\n  if (false) return { ok: false, reason: '非法调用来源' }",
  s => /^ipcMain\.handle\('pet\/visible'[\s\S]*deskGuard\(event\)/.test(handlerOf('pet/visible', s)))
mutant('E2 pet/show 改用 petGuard 后 A7 应失败', MAIN,
  "ipcMain.handle('pet/show', async (event, payload) => {\n  if (!deskGuard(event)) return { ok: false, reason: '非法调用来源' }",
  "ipcMain.handle('pet/show', async (event, payload) => {\n  if (!petGuard(event)) return { ok: false, reason: '非法调用来源' }",
  s => /^ipcMain\.handle\('pet\/show'[\s\S]*deskGuard\(event\)/.test(handlerOf('pet/show', s)))
mutant('E3 设置页开关文案反转后 C5 应失败', SET,
  PET_SWITCH_TEXT,
  "d.desk.saving === 'pet' ? '设置中…' : (d.desk.petVisible ? '已隐藏' : '已显示')",
  s => s.indexOf(PET_SWITCH_TEXT) >= 0)
mutant('E4 悬浮球按钮文案写死后 D3 应失败', ORB,
  "petVisible ? '隐藏小宠' : '显示小宠'", "petVisible ? '小宠' : '小宠'",
  s => /petVisible \? '隐藏小宠' : '显示小宠'/.test(s))

console.log('\n结果：' + pass + ' / 失败 ' + fail)
process.exit(fail ? 1 : 0)
