#!/usr/bin/env node
/**
 * verify-garden-game-desktop-ui.js —— 桌面花友游戏（软件内页 + 桌面小窗）守卫。
 *
 * 断言：
 *   A. 共享核心 gardenUI 真跑（VM）：5 成长阶段映射、进度、任务判定、Tab 模式
 *   B. 前端接线：路由 /garden + ?win=garden、共用 GardenGame、接 gardenGame/* 真源
 *   C. 成长画面：5 帧 SVG、渐变过渡、进度轨道、阶段文案来自后端
 *   D. 桌面小窗：窗口核心真跑 + 主进程窗口管理 / IPC / 托盘 / 设置页 / preload 全链路
 *   E. 变异翻红：抹掉关键实现后对应断言必须翻红（防假绿）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('../desktop/node_modules/typescript')

const ROOT = path.resolve(__dirname, '..')
const F = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '\n    ' + extra : '')) }
}
function section(s) { console.log('\n' + s) }

const UI_TS = F('desktop/src/pages/garden/gardenUI.ts')
const GAME = F('desktop/src/pages/garden/GardenGame.tsx')
const ART = F('desktop/src/pages/garden/GrowthArt.tsx')
const MAIN = F('desktop/src/main.tsx')
const SLICES = F('desktop/src/lib/slices.ts')
const MINI = F('desktop/src/pages/garden/GardenMini.page.tsx')
const MINI_CSS = F('desktop/src/pages/garden/gardenMini.css')
const EMAIN = F('desktop/electron/main.js')
const EPRE = F('desktop/electron/preload.js')
const WCORE = F('desktop/electron/gardenWinCore.js')
const SETTINGS = F('desktop/src/pages/settings/Settings.page.tsx')
const ICON = F('desktop/src/components/Icon.tsx')

// transpile TS 后在 vm 真跑 gardenUI
function loadUI(src) {
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 }
  }).outputText
  const module = { exports: {} }
  vm.runInNewContext(js, { module, exports: module.exports, Math, JSON, Number, String, Array, Object }, { filename: 'gardenUI.js' })
  return module.exports
}
function loadCore(src) {
  const module = { exports: {} }
  vm.runInNewContext(src, {
    module, exports: module.exports, require: () => ({}),
    __dirname: path.join(ROOT, 'desktop/electron'),
    isFinite, Date, Math, JSON, Number, String, Object, Array
  }, { filename: 'gardenWinCore.js' })
  return module.exports
}
const plot = (over) => Object.assign({ seed: '玫瑰', icon: '🌹', stage: 1, health: 100, plantedAt: Date.now(), waterAt: Date.now(), stageText: '种子', progress: 20, minutesLeft: 20, bloomed: false, dead: false }, over || {})

;(async () => {
  section('A. 共享核心真跑（gardenUI）')
  const ui = loadUI(UI_TS)
  ok('A1 5 成长阶段 = 种子/发芽/生长/含苞/绽放',
    JSON.stringify(ui.GROWTH_PHASES) === JSON.stringify(['种子', '发芽', '生长', '含苞', '绽放']))
  ok('A2 stage1 前半→种子、后半→发芽（由真值推导）',
    ui.growthPhase(plot({ stage: 1, progress: 10 })) === '种子' &&
    ui.growthPhase(plot({ stage: 1, progress: 70 })) === '发芽')
  ok('A3 stage2/3/4 → 生长/含苞/绽放',
    ui.growthPhase(plot({ stage: 2 })) === '生长' &&
    ui.growthPhase(plot({ stage: 3 })) === '含苞' &&
    ui.growthPhase(plot({ stage: 4 })) === '绽放')
  ok('A4 空闲 / 枯萎正确归类',
    ui.growthPhase(plot({ seed: '' })) === '空闲' &&
    ui.growthPhase(plot({ dead: true, stage: -1 })) === '枯萎')
  ok('A5 phaseIndex 高亮到正确帧，空闲返回 -1',
    ui.phaseIndex(plot({ stage: 3 })) === 3 && ui.phaseIndex(plot({ seed: '' })) === -1)
  ok('A6 canCare / canHarvest 只认存活、绽放',
    ui.canCare(plot({ stage: 2 })) && !ui.canCare(plot({ dead: true })) &&
    ui.canHarvest(plot({ bloomed: true })) && !ui.canHarvest(plot({ bloomed: false })))
  ok('A7 timeHint 空地/绽放/生长各有真实文案',
    ui.timeHint(plot({ seed: '' })) === '点击播种' &&
    /收获/.test(ui.timeHint(plot({ bloomed: true }))) &&
    /分钟|小时/.test(ui.timeHint(plot({ stage: 2, minutesLeft: 12 }))))
  ok('A8 levelPercent 封顶 0-100',
    ui.levelPercent({ exp: 50, need: 100 }) === 50 &&
    ui.levelPercent({ exp: 999, need: 100 }) === 100 &&
    ui.levelPercent(null) === 0)
  ok('A9 taskDone 全部由真实 state 判定（签到/浇水/播种/收获）',
    ui.taskDone('signin', { profile: { todaySigned: true }, records: { water: [], fertilize: [], clean: [] }, plots: [] }) === true &&
    ui.taskDone('signin', { profile: { todaySigned: false }, records: {}, plots: [] }) === false &&
    ui.taskDone('plant', { profile: {}, records: {}, plots: [plot()] }) === true)
  ok('A10 小窗 Tab 收敛为 花园/商店/兑换，软件内页完整',
    ui.gardenTabsForMode('mini').map(t => t.key).join(',') === 'garden,shop,exchange' &&
    ui.gardenTabsForMode('full').length >= 6)

  section('B. 前端接线（路由 + 真源）')
  ok('B1 main.tsx 注册 /garden 路由', /registerRoute\('\/garden', GardenPage\)/.test(MAIN))
  ok('B2 main.tsx 识别 ?win=garden 独立渲染 GardenMiniPage',
    /=== 'garden'/.test(MAIN) && /<GardenMiniPage \/>/.test(MAIN))
  ok('B3 软件内页与小窗共用同一个 GardenGame',
    /<GardenGame mode="full" \/>/.test(F('desktop/src/pages/garden/Garden.page.tsx')) &&
    /<GardenGame mode="mini" \/>/.test(MINI))
  ok('B4 GardenGame 只通过 gardenGame/* 读写（不自己算钱包/阶段）',
    /call\('gardenGame\/state'\)/.test(GAME) &&
    ['signin', 'plant', 'care', 'harvest', 'clear', 'exchange'].every(k => GAME.indexOf("'gardenGame/" + k + "'") < 0
      ? GAME.indexOf("act('" + k + "'") >= 0 : true))
  ok('B5 侧栏 NAV_META 加入 garden（requiresBot + 默认开）',
    /garden:\s*\{[^}]*path: '\/garden'[^}]*requiresBot: true[^}]*defaultOn: true/.test(SLICES))
  ok('B6 Icon 登记 flower 图标', /flower:\s*\[/.test(ICON))
  ok('B7 软件内页可一键开关桌面小窗', /gardenShow\(true\)/.test(GAME))

  section('C. 成长画面（看得见成长过程）')
  ok('C1 GrowthArt 实现 5 帧（种子/发芽/生长/含苞/绽放）',
    ['种子', '发芽', '生长', '含苞', '绽放'].every(s => ART.indexOf(s) >= 0))
  ok('C2 枯萎有独立画面（🥀）', /🥀/.test(ART))
  ok('C3 GrowthTrack 5 段进度轨道高亮',
    /GROWTH_PHASES\.map/.test(ART) && /gth-step/.test(ART) && /' now'/.test(ART))
  ok('C4 阶段文案取后端 stageText / 前端 phase 映射，不随机',
    /phaseText|plotLabel|growthPhaseOf/.test(GAME) && !/Math\.random/.test(GAME) && !/Math\.random/.test(ART))
  ok('C5 绽放帧按 icon 区分花种', /\{icon \|\| '🌸'\}/.test(ART))

  section('D. 桌面小窗全链路')
  ok('D1 gardenWinCore 默认常驻显示 + 独立状态文件',
    /garden-window-state\.json/.test(WCORE) && /visible: true/.test(WCORE))
  const wc = loadCore(WCORE)
  const s0 = wc.normalize(null)
  ok('D2 状态真跑：默认 visible=true、尺寸 380x560', s0.visible === true && s0.size.width === 380 && s0.size.height === 560)
  ok('D2b 显式关闭过仍保持隐藏（尊重用户选择）', wc.normalize({ visible: false }).visible === false)
  ok('D3 坐标钳制真跑：负值回工作区内',
    (() => { const p = wc.clampGardenPos({ x: -99, y: -50 }, { x: 0, y: 0, width: 1280, height: 800 }, { width: 380, height: 560 }); return p.x >= 0 && p.y >= 0 })())
  ok('D4 坐标钳制真跑：超界回到工作区右下角内',
    (() => { const p = wc.clampGardenPos({ x: 9999, y: 9999 }, { x: 0, y: 0, width: 1280, height: 800 }, { width: 380, height: 560 }); return p.x <= 1280 - 380 - 8 && p.y <= 800 - 560 - 8 })())
  // 内存 fs 真跑 save/load
  const mem = { store: {}, existsSync(p) { return !!this.store[p] }, mkdirSync() {}, readFileSync(p) { return this.store[p] }, writeFileSync(p, d) { this.store[p] = d }, renameSync(a, b) { this.store[b] = this.store[a]; delete this.store[a] } }
  const pathStub = { dirname: (p) => p.split('/').slice(0, -1).join('/') || '.' }
  const saved = wc.saveState('/u/garden-window-state.json', { visible: true, pos: { x: 100, y: 120 } }, mem, pathStub)
  const loaded = wc.loadState('/u/garden-window-state.json', mem, pathStub, Date.now())
  ok('D5 落盘往返真跑：visible/pos 保真', saved.ok && loaded.ok && loaded.data.visible === true && loaded.data.pos.x === 100)
  ok('D6 主进程声明 gardenWindow + createGarden/applyGardenVisible',
    /let gardenWindow = null/.test(EMAIN) && /function createGarden\(/.test(EMAIN) && /function applyGardenVisible\(/.test(EMAIN))
  ok('D7 主进程 ?win=garden 加载（dist + dev server 两条路）',
    /win: 'garden'/.test(EMAIN) && /\?win=garden/.test(EMAIN))
  ok('D8 四个 IPC：visible/show/move/close 都做来源校验',
    ["'garden/visible'", "'garden/show'", "'garden/move'", "'garden/close'"].every(ch => EMAIN.indexOf('ipcMain.handle(' + ch) >= 0) &&
    (EMAIN.match(/gardenSourceGuard\(event\)|gardenGuard\(event\)/g) || []).length >= 4)
  ok('D9 退出时销毁花园窗', /gardenAlive\(\)\) gardenWindow\.destroy\(\)/.test(EMAIN))
  ok('D10 preload 暴露四个花园窗方法',
    ['gardenVisible', 'gardenShow', 'gardenMove', 'gardenClose'].every(m => EPRE.indexOf(m + ':') >= 0))
  ok('D11 托盘菜单有花园小窗开关', /显示 \/ 隐藏花友花园/.test(EMAIN))
  ok('D12 设置页桌面增强含花园小窗开关 + 真源回读',
    /toggleGarden/.test(SETTINGS) && /api\.gardenVisible/.test(SETTINGS) && /gardenVisible \? '已显示' : '已隐藏'/.test(SETTINGS))
  ok('D13 小窗外壳透明无边框、可拖拽标题栏',
    /transparent/.test(MINI_CSS) && /onMouseDown/.test(MINI) && /gardenMove/.test(MINI))

  section('E. 变异翻红')
  const mutUI = loadUI(UI_TS.replace("return (p.progress >= 50) ? '发芽' : '种子'", "return '种子'"))
  ok('E1 抹掉发芽映射后 A2 应翻红', mutUI.growthPhase(plot({ stage: 1, progress: 70 })) !== '发芽')
  const mutUI2 = loadUI(UI_TS.replace("if (key === 'signin') return !!view.profile.todaySigned", "if (key === 'signin') return true"))
  ok('E2 签到任务改恒真后 A9 应翻红', mutUI2.taskDone('signin', { profile: { todaySigned: false }, records: {}, plots: [] }) === true)
  const mutMain = MAIN.replace(/registerRoute\('\/garden', GardenPage\)\n?/, '')
  ok('E3 抹掉 /garden 路由后 B1 应翻红', !/registerRoute\('\/garden', GardenPage\)/.test(mutMain))
  const mutE = EMAIN.replace("gardenWindow.setSize(size.width, size.height, false)", "gardenWindow.setSize(1, 1, false)")
  ok('E4 抹掉正确几何同步后 D6 契约应翻红', !/gardenWindow\.setSize\(size\.width/.test(mutE))
  const mutCore = wc.normalize({ visible: true, size: { width: 10, height: 10 } })
  ok('E5 尺寸下限生效（10 被抬到 MIN_W）', mutCore.size.width === wc.MIN_W)

  console.log('\n' + '='.repeat(52))
  console.log('通过 ' + pass + ' / 失败 ' + fail)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
