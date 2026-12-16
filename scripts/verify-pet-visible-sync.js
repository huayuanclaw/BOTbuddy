#!/usr/bin/env node
/**
 * verify-pet-visible-sync.js —— 「小宠可见性跨窗口同步」守卫（照 garden/changed 范式）。
 *
 * 背景：小宠可见性真源 pet-state.json.visible，设置页开关 / 悬浮球快捷按钮 / 托盘
 *   三端各自只在挂载时读一次；pet/show 改 visible 后没有广播，导致设置页切换后
 *   悬浮球按钮态过期（要重开才刷新）。
 * 修复：applyPetVisible（单一收敛点）成功后 notifyPetVisible() 广播给主窗口+悬浮球+小宠窗，
 *   各端 onPetVisibleChanged 回读 pet/visible 真源 + 8s 轮询兜底。
 *
 * 断言：
 *   A. preload 暴露 onPetVisibleChanged 订阅通道
 *   B. 主进程 notifyPetVisible 广播给三端 + applyPetVisible 收敛点调用
 *   C. 设置页 / 悬浮球订阅 + 轮询兜底
 *   D. 变异翻红
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const MAIN = fs.readFileSync(path.join(ROOT, 'desktop', 'electron', 'main.js'), 'utf8')
const PRELOAD = fs.readFileSync(path.join(ROOT, 'desktop', 'electron', 'preload.js'), 'utf8')
const SETTINGS = fs.readFileSync(path.join(ROOT, 'desktop', 'src', 'pages', 'settings', 'Settings.page.tsx'), 'utf8')
const ORB = fs.readFileSync(path.join(ROOT, 'desktop', 'src', 'pages', 'orb', 'Orb.page.tsx'), 'utf8')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '\n    ' + extra : '')) }
}
function section(s) { console.log('\n' + s) }

;(async () => {
  section('A. preload 订阅通道')
  ok('A1 onPetVisibleChanged 暴露', /onPetVisibleChanged:\s*\(cb\)/.test(PRELOAD))
  ok('A2 订阅用 ipcRenderer.on + removeListener 清理',
    /ipcRenderer\.on\('pet\/visible-changed', listener\)/.test(PRELOAD) && /removeListener\('pet\/visible-changed', listener\)/.test(PRELOAD))

  section('B. 主进程广播链路')
  ok('B1 notifyPetVisible 广播函数存在', /function notifyPetVisible\(\)/.test(MAIN))
  ok('B2 广播给主窗口', /mainWindow\.webContents\.send\('pet\/visible-changed'/.test(MAIN))
  ok('B3 广播给悬浮球', /orbWindow\.webContents\.send\('pet\/visible-changed'/.test(MAIN))
  ok('B4 广播给小宠窗', /petWindow\.webContents\.send\('pet\/visible-changed'/.test(MAIN))
  ok('B5 收敛点 applyPetVisible 成功后调用广播', /if \(saved\.ok\) notifyPetVisible\(\)/.test(MAIN))
  ok('B6 只发信号(at)不传数据', /send\('pet\/visible-changed', \{ at \}\)/.test(MAIN))

  section('C. 三端订阅接线')
  ok('C1 设置页 watchPetVisible 订阅 + 轮询', /function watchPetVisible\(/.test(SETTINGS) && /onPetVisibleChanged\(refresh\)/.test(SETTINGS) && /setInterval\(refresh, 8000\)/.test(SETTINGS))
  ok('C2 设置页 onLoad 挂接 watchPetVisible', /watchPetVisible\(\(\) => this\.loadDesk\(\)\)/.test(SETTINGS))
  ok('C3 设置页重复进入先清理旧订阅/定时器', /if \(_petVisOff\) \{ _petVisOff\(\); _petVisOff = null \}/.test(SETTINGS) && /clearInterval\(_petVisTimer\)/.test(SETTINGS))
  ok('C4 悬浮球 reloadPet 回读真源', /const reloadPet = \(\) => \{/.test(ORB) && /a\.petVisible\(\)/.test(ORB))
  ok('C5 悬浮球订阅 onPetVisibleChanged', /a\.onPetVisibleChanged\(reloadPet\)/.test(ORB))
  ok('C6 悬浮球轮询兜底 + 卸载清理', /setInterval\(reloadPet, 8000\)/.test(ORB) && /if \(offPet\) offPet\(\)/.test(ORB))

  section('D. 变异翻红')
  {
    const m = MAIN.replace('if (saved.ok) notifyPetVisible()', '/* no broadcast */')
    ok('D1 抹掉收敛点广播后 B5 翻红', !/if \(saved\.ok\) notifyPetVisible\(\)/.test(m))
  }
  {
    const m = MAIN.replace(/orbWindow\.webContents\.send\('pet\/visible-changed', \{ at \}\)/, '/* no orb broadcast */')
    ok('D2 抹掉悬浮球广播后 B3 翻红', !/orbWindow\.webContents\.send\('pet\/visible-changed'/.test(m))
  }
  {
    const m = SETTINGS.replace('watchPetVisible(() => this.loadDesk())', '/* no watch */')
    ok('D3 抹掉设置页订阅后 C2 翻红', !/watchPetVisible\(\(\) => this\.loadDesk\(\)\)/.test(m))
  }
  {
    const m = ORB.replace('if (typeof a.onPetVisibleChanged === \'function\') offPet = a.onPetVisibleChanged(reloadPet)', '/* no subscribe */')
    ok('D4 抹掉悬浮球订阅后 C5 翻红', !/a\.onPetVisibleChanged\(reloadPet\)/.test(m))
  }
  {
    const m = ORB.replace('const petTimer = setInterval(reloadPet, 8000)', 'const petTimer = 0')
    ok('D5 抹掉悬浮球轮询后 C6 翻红', !/setInterval\(reloadPet, 8000\)/.test(m))
  }

  console.log('\n==================================================')
  console.log(`通过 ${pass} / 失败 ${fail}`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
