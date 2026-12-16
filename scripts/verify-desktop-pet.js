'use strict'
/**
 * 桌面机器人小宠守卫（2026-12-16）
 * 真跑 petCore 纯函数（vm 加载真实源码）+ 源码契约断言 + 变异翻红；
 * 不依赖 Electron / 网络 / fs 真实写入（内存桩）。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const CORE = fs.readFileSync(path.join(ROOT, 'desktop/electron/petCore.js'), 'utf8')
const MAIN = fs.readFileSync(path.join(ROOT, 'desktop/electron/main.js'), 'utf8')
const PRELOAD = fs.readFileSync(path.join(ROOT, 'desktop/electron/preload.js'), 'utf8')
const TSX = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/pet/Pet.page.tsx'), 'utf8')
const UI = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/pet/petUI.ts'), 'utf8')
const MAINTSX = fs.readFileSync(path.join(ROOT, 'desktop/src/main.tsx'), 'utf8')
const CSS = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/pet/pet.css'), 'utf8')

let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('  ✓ ' + name + (detail ? '  ' + detail : '')) }
  else { fail++; console.log('  ✗ ' + name + (detail ? '  ' + detail : '')) }
}

// 用 vm 真跑真实源码（注入 module/exports）
function loadCore(src) {
  const sandbox = { module: { exports: {} }, exports: {}, console, Math, Number, String, Object, JSON, isFinite }
  sandbox.exports = sandbox.module.exports
  vm.runInNewContext(src, sandbox, { filename: 'petCore.js' })
  return sandbox.module.exports
}
const C = loadCore(CORE)

// 内存 fs/path 桩：验证原子写 + fail-closed
function memFs(initial) {
  const store = Object.assign({}, initial || {})
  return {
    store,
    existsSync: (p) => Object.prototype.hasOwnProperty.call(store, p),
    readFileSync: (p) => { if (!store[p]) throw new Error('ENOENT'); return store[p] },
    mkdirSync: () => {},
    writeFileSync: (p, d) => { store[p] = String(d) },
    renameSync: (a, b) => { store[b] = store[a]; delete store[a] }
  }
}
const memPath = { dirname: (p) => p.replace(/\/[^/]*$/, '') || '/' }

console.log('\nA. 常量与动作白名单')
ok('A1 默认常驻可见（用户要求启动后持续显示）', C.DEFAULT_PET.visible === true)
ok('A2 五个日常动作 + 猜拳游戏均在白名单',
  ['feed', 'pat', 'play', 'wash', 'rest', 'game'].every(k => C.ACTION_KEYS.indexOf(k) >= 0))
ok('A3 成长/饱食/心情/疲劳/清洁五维齐全',
  ['exp', 'hunger', 'mood', 'fatigue', 'clean'].every(k => k in C.DEFAULT_PET))
ok('A4 时间衰减 8 小时封顶', C.DECAY_CAP_HOURS === 8)

console.log('\nB. 等级 / 情绪 / 归一化')
ok('B1 levelOf 与群养成同口径 floor(sqrt(exp/50))+1',
  C.levelOf(0) === 1 && C.levelOf(50) === 2 && C.levelOf(200) === 3 && C.levelOf(450) === 4)
ok('B2 expBase/expNext 逆运算正确', C.expBaseOf(3) === 200 && C.expNextOf(3) === 450)
ok('B3 情绪优先级：疲劳>饥饿>清洁>心情',
  C.moodOf({ fatigue: 80, hunger: 10, clean: 10, mood: 10 }) === 'sleepy' &&
  C.moodOf({ fatigue: 10, hunger: 10, clean: 10, mood: 80 }) === 'hungry' &&
  C.moodOf({ fatigue: 10, hunger: 80, clean: 10, mood: 80 }) === 'dirty' &&
  C.moodOf({ fatigue: 10, hunger: 80, clean: 80, mood: 10 }) === 'sad' &&
  C.moodOf({ fatigue: 10, hunger: 80, clean: 80, mood: 90 }) === 'happy')
ok('B4 归一化钳制数值到 0-100，越界回边界', (() => {
  const n = C.normalizePetState({ hunger: 999, mood: -50, fatigue: 150, clean: 30, exp: -10, name: '' })
  return n.hunger === 100 && n.mood === 0 && n.fatigue === 100 && n.clean === 30 && n.exp === 0 && n.name === '小芽'
})())
ok('B4b 新档（空对象）保留健康默认值 70/70/20/70', (() => {
  const n = C.normalizePetState({})
  return n.hunger === 70 && n.mood === 70 && n.fatigue === 20 && n.clean === 70
})())
ok('B4c 非法字段回落默认值而非 0（' + '真实 bug 回归' + '）', (() => {
  const n = C.normalizePetState({ hunger: 'abc', mood: null, fatigue: undefined, clean: '' })
  return n.hunger === 70 && n.mood === 70 && n.fatigue === 20 && n.clean === 70
})())
ok('B5 visible 只有显式 false 才关（老档兼容）',
  C.normalizePetState({}).visible === true && C.normalizePetState({ visible: false }).visible === false)

console.log('\nC. 动作真跑（状态变化符合预期）')
const feed = C.applyAction(C.DEFAULT_PET, 'feed')
ok('C1 喂食：饱食 +22、成长 +5、次数 +1',
  feed.ok && feed.delta.hunger === 22 && feed.delta.exp === 5 && feed.state.actCount === 1 && feed.state.feed === 1)
const wash = C.applyAction(C.DEFAULT_PET, 'wash')
ok('C2 清洁：清洁 +30', wash.ok && wash.delta.clean === 30 && wash.state.clean === 100)
const rest = C.applyAction({ ...C.DEFAULT_PET, fatigue: 80 }, 'rest')
ok('C3 休息：疲劳下降（80-32=48）', rest.ok && rest.state.fatigue === 48)
const play = C.applyAction(C.DEFAULT_PET, 'play')
ok('C4 玩耍：成长 +8、心情 +11、疲劳 +10',
  play.ok && play.delta.exp === 8 && play.delta.mood === 11 && play.delta.fatigue === 10)
const gameWin = C.applyAction(C.DEFAULT_PET, 'game', { outcome: 'win' })
const gameLose = C.applyAction(C.DEFAULT_PET, 'game', { outcome: 'lose' })
ok('C5 猜拳：赢心情 +18（12+6）、输 +10（12-2）',
  gameWin.delta.mood === 18 && gameLose.delta.mood === 10)
ok('C6 未知动作 fail-closed 拒绝', C.applyAction(C.DEFAULT_PET, 'hack').ok === false)
ok('C7 升级检测：临界点触发', C.applyAction({ ...C.DEFAULT_PET, exp: 45 }, 'feed').leveledUp === true)
ok('C8 数值钳制：满饱食再喂不超 100',
  C.applyAction({ ...C.DEFAULT_PET, hunger: 95 }, 'feed').state.hunger === 100)

console.log('\nD. 时间衰减 + 本地保存')
ok('D1 离线 3 小时：饱食 -18、疲劳 +15（封顶内线性）', (() => {
  const s = C.decayPet({ ...C.DEFAULT_PET, hunger: 80, fatigue: 20, lastAt: 1000 }, 1000 + 3 * 3600000)
  return s.hunger === 62 && s.fatigue === 35
})())
ok('D2 超过 8 小时按 8 小时封顶', (() => {
  const s = C.decayPet({ ...C.DEFAULT_PET, hunger: 100, lastAt: 1000 }, 1000 + 48 * 3600000)
  return s.hunger === 100 - 6 * 8
})())
ok('D3 新档 lastAt=0 不衰减', (() => {
  const s = C.decayPet({ ...C.DEFAULT_PET, hunger: 50, lastAt: 0 }, Date.now() + 99999999)
  return s.hunger === 50
})())
ok('D4 保存走临时文件 + rename 原子写', (() => {
  const f = memFs({}); const r = C.savePetState('/u/pet-state.json', C.DEFAULT_PET, f, memPath)
  return r.ok && !!f.store['/u/pet-state.json'] && !f.store['/u/pet-state.json.tmp']
})())
ok('D5 读档：文件损坏 fail-closed 回默认并给 reason', (() => {
  const f = memFs({ '/u/pet-state.json': '{bad json' })
  const r = C.loadPetState('/u/pet-state.json', f, memPath, 1000)
  return r.ok === false && r.data.name === '小芽' && !!r.reason
})())
ok('D6 读档：存在但非对象回默认', (() => {
  const f = memFs({ '/u/pet-state.json': '[]' })
  const r = C.loadPetState('/u/pet-state.json', f, memPath, 1000)
  return r.ok === false && r.data.exp === 0
})())
ok('D7 位置钳制在工作区内', (() => {
  const p = C.clampPetPos({ x: 99999, y: -500 }, { x: 0, y: 0, width: 1920, height: 1080 }, { w: 300, h: 408 })
  return p.x === 1920 - 300 && p.y === 0
})())

console.log('\nE. 主进程 / 前端契约')
ok('E1 main.js 启动时创建小宠（常驻）', /whenReady[\s\S]{0,800}createPet\(\)/.test(MAIN))
ok('E2 5 个小宠 IPC 全部注册且来源校验',
  ['pet/state', 'pet/act', 'pet/move', 'pet/toggle', 'pet/close', 'pet/rename'].every(k => MAIN.indexOf("'" + k + "'") >= 0) &&
  /petGuard\(event\)/.test(MAIN))
ok('E3 托盘有显示/隐藏机器人小宠入口', MAIN.indexOf('显示 / 隐藏机器人小宠') >= 0)
ok('E4 preload 暴露完整小宠 API',
  ['petState', 'petAct', 'petMove', 'petToggle', 'petClose', 'petRename', 'onPetState'].every(k => PRELOAD.indexOf(k) >= 0))
ok('E5 main.tsx 按 ?win=pet 走轻量树', /win=pet/.test(MAINTSX) && /PetPage/.test(MAINTSX))
ok('E6 前端有喂食/清洁/休息/摸头/玩耍动作入口',
  ["kind: 'feed'", "kind: 'wash'", "kind: 'rest'", "kind: 'pat'", "kind: 'play'"].every(s => UI.indexOf(s) >= 0))
ok('E7 猜拳小游戏三选一', ['rock', 'scissors', 'paper'].every(s => UI.indexOf("'" + s + "'") >= 0))
ok('E8 面板含五维状态条', ['成长值', '饱食', '心情', '体力', '清洁'].every(s => TSX.indexOf(s) >= 0))
ok('E9 有动画反馈与本地保存说明', /pet-anim-/.test(TSX) && /数据保存在本机/.test(TSX))
ok('E10 头像直接用 BOTBUDDY logo 图片（与标题栏 / 悬浮球同源，vite 打包离线可用）',
  /import logo from '@\/assets\/botbuddy-logo\.jpg'/.test(TSX) &&
  /<img src=\{logo\} className=\{'pet-avatar pet-anim-' \+ anim\}/.test(TSX) &&
  /alt=\{'机器人小宠 · ' \+ MOOD_TEXT\[mood\]\.title\}/.test(TSX))
ok('E11 logo 资源存在且被标题栏/悬浮球/小宠三处共用（同一张图）',
  fs.existsSync(path.join(ROOT, 'desktop/src/assets/botbuddy-logo.jpg')) &&
  TSX.indexOf('botbuddy-logo.jpg') >= 0 &&
  fs.readFileSync(path.join(ROOT, 'desktop/src/layout/TitleBar.tsx'), 'utf8').indexOf('botbuddy-logo.jpg') >= 0 &&
  fs.readFileSync(path.join(ROOT, 'desktop/src/pages/orb/Orb.page.tsx'), 'utf8').indexOf('botbuddy-logo.jpg') >= 0)
ok('E12 头像圆形裁剪 + 球态白边，方图贴合透明球态',
  /\.pet-avatar \{[^}]*object-fit: cover; border-radius: 50%/.test(CSS) &&
  /\.pet-ball-root \.pet-avatar \{[^}]*border: 2px solid/.test(CSS))

console.log('\nF. 变异翻红（改坏源码，对应断言必须失败）')
function mutant(label, from, to, check) {
  if (CORE.indexOf(from) < 0) { ok(label, false, '锚点未找到'); return }
  const mutated = loadCore(CORE.replace(from, to))
  ok(label, check(mutated) === false)
}
mutant('F1 默认可见改为 false 后 A1 应失败', 'visible: true    //', 'visible: false   //', m => m.DEFAULT_PET.visible === true)
mutant('F2 移除 action 白名单限制后 C6 应失败（抛错也算翻红）',
  "if (ACTION_KEYS.indexOf(k) < 0) return { ok: false, reason: '未知动作：' + k, state: s }", '', m => {
    try { return m.applyAction(m.DEFAULT_PET, 'hack').ok !== false } catch (e) { return false }
  })
mutant('F3 时间衰减封顶改大后 D2 应失败', 'DECAY_CAP_HOURS = 8', 'DECAY_CAP_HOURS = 48', m => m.DECAY_CAP_HOURS === 8)
mutant('F4 等级公式篡改后 B1 应失败', 'return Math.floor(Math.sqrt(e / 50)) + 1', 'return Math.floor(Math.sqrt(e / 50)) + 2', m => m.levelOf(0) === 1)
mutant('F5 保存去掉 rename 后 D4 应失败', 'fs.renameSync(tmp, file)', '', m => {
  const f = memFs({}); m.savePetState('/u/p.json', m.DEFAULT_PET, f, memPath)
  return !!f.store['/u/p.json'] && !f.store['/u/p.json.tmp']
})
// 头像守卫翻红：改坏 TSX 源码后对应断言必须失败
function mutantTsx(label, from, to, check) {
  if (TSX.indexOf(from) < 0) { ok(label, false, '锚点未找到'); return }
  ok(label, check(TSX.split(from).join(to)) === false)
}
mutantTsx('F6 头像改成别的图片后 E10 应失败', "@/assets/botbuddy-logo.jpg", "@/assets/other.jpg",
  s => /import logo from '@\/assets\/botbuddy-logo\.jpg'/.test(s))
mutantTsx('F7 头像 img 改回 svg 后 E10 应失败', '<img src={logo}', '<svg src={logo}',
  s => /<img src=\{logo\} className=\{'pet-avatar/.test(s))

console.log('\n结果：' + pass + ' / 失败 ' + fail)
process.exit(fail ? 1 : 0)
