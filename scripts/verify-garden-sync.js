#!/usr/bin/env node
/**
 * verify-garden-sync.js —— 「桌面小窗与软件内页花园数据同步」守卫。
 *
 * 背景：软件内页(/garden，主窗口)与桌面小窗(?win=garden，独立窗口)是两个渲染进程，
 *   各自只在挂载时读一次后端 gardenGame/state；任一端写操作后另一端不刷新 → 显示旧数据
 *   （截图：内页已种雏菊「生长1/空地5」，小窗仍「生长0/空地6」）。
 * 修复：写操作成功 → 渲染层 gardenChanged() → 主进程校验来源后广播 garden/changed
 *   给主窗口 + 小窗 → 各端 onGardenChanged 静默回读真源；另加定时轮询兜底。
 *
 * 断言：
 *   A. preload 暴露 gardenChanged / onGardenChanged 通道
 *   B. 主进程注册 garden/changed handler + 来源校验 + 广播给两端
 *   C. GardenGame 订阅广播 + 定时轮询 + 写操作后广播
 *   D. 变异翻红：抹掉任一环后断言翻红
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const MAIN = fs.readFileSync(path.join(ROOT, 'desktop', 'electron', 'main.js'), 'utf8')
const PRELOAD = fs.readFileSync(path.join(ROOT, 'desktop', 'electron', 'preload.js'), 'utf8')
const GAME = fs.readFileSync(path.join(ROOT, 'desktop', 'src', 'pages', 'garden', 'GardenGame.tsx'), 'utf8')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '\n    ' + extra : '')) }
}
function section(s) { console.log('\n' + s) }

;(async () => {
  section('A. preload 通道暴露')
  ok('A1 gardenChanged 调用通道存在', /gardenChanged:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('garden\/changed'\)/.test(PRELOAD))
  ok('A2 onGardenChanged 订阅通道存在', /onGardenChanged:\s*\(cb\)/.test(PRELOAD))
  ok('A3 订阅用 ipcRenderer.on + 清理 removeListener',
    /ipcRenderer\.on\('garden\/changed', listener\)/.test(PRELOAD) && /removeListener\('garden\/changed', listener\)/.test(PRELOAD))

  section('B. 主进程广播链路')
  ok('B1 注册 garden/changed handler', /ipcMain\.handle\('garden\/changed'/.test(MAIN))
  ok('B2 handler 有来源校验 gardenSourceGuard', /ipcMain\.handle\('garden\/changed', async \(event\) => \{\s*if \(!gardenSourceGuard\(event\)\)/.test(MAIN))
  ok('B3 广播给主窗口 mainWindow.webContents.send', /mainWindow\.webContents\.send\('garden\/changed'/.test(MAIN))
  ok('B4 广播给花园小窗 gardenWindow.webContents.send', /gardenWindow\.webContents\.send\('garden\/changed'/.test(MAIN))
  ok('B5 广播前判窗口存活（防销毁窗口 send 抛错）',
    /if \(windowAlive\(\) && mainWindow && !mainWindow\.isDestroyed\(\)\)/.test(MAIN) && /if \(gardenAlive\(\)\)/.test(MAIN))
  ok('B6 广播只发信号(at)，不携带花园数据（防跨窗传脏数据）',
    /\{ at \}/.test(MAIN) && !/send\('garden\/changed',\s*r\.data/.test(MAIN))

  section('C. GardenGame 双端刷新接线')
  ok('C1 订阅 onGardenChanged 后静默回读', /onGardenChanged\(\(\) => \{ loadRef\.current\(true\) \}\)/.test(GAME))
  ok('C2 loadRef 固定最新 load 引用（避免反复解绑）', /const loadRef = useRef\(load\)/.test(GAME) && /loadRef\.current = load/.test(GAME))
  ok('C3 定时轮询兜底 setInterval 8000ms', /setInterval\(\(\) => \{ loadRef\.current\(true\) \}, 8000\)/.test(GAME))
  ok('C4 组件卸载清理订阅与定时器', /if \(off\) off\(\)/.test(GAME) && /clearInterval\(timer\)/.test(GAME))
  ok('C5 notifyChanged helper 调用 gardenChanged', /gardenChanged\(\)/.test(GAME) && /const notifyChanged =/.test(GAME))
  const notifyCalls = (GAME.match(/(?<!const )notifyChanged\(\)/g) || []).length
  ok('C6 写操作(act)/绑定/解绑成功后都广播（3处调用）', notifyCalls === 3, '调用数=' + notifyCalls)

  section('D. 变异翻红')
  {
    const m = PRELOAD.replace("gardenChanged: () => ipcRenderer.invoke('garden/changed')", "gardenChanged: () => Promise.resolve({ ok: false })")
    ok('D1 抹掉 preload gardenChanged 后 A1 翻红', !/gardenChanged:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('garden\/changed'\)/.test(m))
  }
  {
    const m = MAIN.replace(/mainWindow\.webContents\.send\('garden\/changed', \{ at \}\)/, "/* no broadcast */")
    ok('D2 抹掉主窗口广播后 B3 翻红', !/mainWindow\.webContents\.send\('garden\/changed'/.test(m))
  }
  {
    const m = MAIN.replace(/ipcMain\.handle\('garden\/changed', async \(event\) => \{\s*if \(!gardenSourceGuard\(event\)\) return \{ ok: false, reason: '非法调用来源' \}/, "ipcMain.handle('garden/changed', async (event) => {")
    ok('D3 抹掉来源校验后 B2 翻红', !/ipcMain\.handle\('garden\/changed', async \(event\) => \{\s*if \(!gardenSourceGuard\(event\)\)/.test(m))
  }
  {
    const m = GAME.replace(/if \(typeof a\.onGardenChanged === 'function'\) \{[\s\S]*?\n    \}/, '/* no subscribe */')
    ok('D4 抹掉前端订阅后 C1 翻红', !/onGardenChanged\(\(\) => \{ loadRef\.current\(true\) \}\)/.test(m))
  }
  {
    const m = GAME.replace('const timer = window.setInterval(() => { loadRef.current(true) }, 8000)', 'const timer = 0')
    ok('D5 抹掉定时轮询后 C3 翻红', !/setInterval\(\(\) => \{ loadRef\.current\(true\) \}, 8000\)/.test(m))
  }
  {
    const m = GAME.replace(/notifyChanged\(\)/g, '/* no notify */')
    ok('D6 抹掉写操作广播后调用点归零（翻红）', (m.match(/notifyChanged\(\)/g) || []).length === 0)
  }

  console.log('\n==================================================')
  console.log(`通过 ${pass} / 失败 ${fail}`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
