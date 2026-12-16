// 守卫：桌面增强（开机自启 / 信息浮窗 / 气泡悬浮球）全链路契约锁。
// 运行：node scripts/verify-desktop-features.js
// 设计原则（沿用项目守卫铁律）：
//   ① 先断言提取数 > 0，否则一切断言都在空串上跑 ⇒ 假绿。
//   ② 纯逻辑真跑（deskPrefs / autoLaunch / orbCore），不写真实注册表/文件。
//   ③ 变异翻红：喂违规样本必须被检测器抓到，否则检测器是假的。
//   ④ IPC 双向锁：preload 暴露的通道 ↔ 主进程注册的 handler。
//   ⑤ 安全铁律：来源校验、fail-closed、默认全关、路由白名单。
const fs = require('fs')
const path = require('path')
const vm = require('vm')
// typescript 装在 desktop/node_modules（根目录没有），按真实位置加载
const ts = (() => { try { return require(path.join(__dirname, '../desktop/node_modules/typescript')) } catch (e) { return null } })()

const ROOT = path.join(__dirname, '..')
const E = path.join(ROOT, 'desktop/electron')
const D = path.join(ROOT, 'desktop/src')
let pass = 0, fail = 0
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✅ ' + msg) }
  else { fail++; console.log('  ❌ ' + msg) }
}
function read(p) { try { return fs.readFileSync(p, 'utf8') } catch (e) { return '' } }

const prefsSrc = read(path.join(E, 'deskPrefs.js'))
const autoSrc = read(path.join(E, 'autoLaunch.js'))
const mainSrc = read(path.join(E, 'main.js'))
const preloadSrc = read(path.join(E, 'preload.js'))
const orbCoreSrc = read(path.join(D, 'lib/orbCore.ts'))
const orbPageSrc = read(path.join(D, 'pages/orb/Orb.page.tsx'))
const orbCssSrc = read(path.join(D, 'pages/orb/orb.css'))
const mainTxs = read(path.join(D, 'main.tsx'))
const appTxs = read(path.join(D, 'App.tsx'))
const settingsSrc = read(path.join(D, 'pages/settings/Settings.page.tsx'))

// 真跑 CommonJS 模块（用 vm 包一层 module/exports，模拟 require）
function loadCJS(src, sandboxExtras) {
  const module = { exports: {} }
  const sb = Object.assign({
    module, exports: module.exports, require, console,
    process, __dirname: E, Buffer, setTimeout, clearTimeout
  }, sandboxExtras || {})
  vm.createContext(sb)
  new vm.Script(src, { filename: 'module.js' }).runInContext(sb)
  return module.exports
}

console.log('\n=== A. 桌面偏好 deskPrefs（真跑，fail-closed）===')
ok(prefsSrc.length > 800, 'deskPrefs 源码非空（先自证非空）')
const prefs = loadCJS(prefsSrc)
ok(prefs && typeof prefs.normalizePrefs === 'function' && typeof prefs.clampPos === 'function',
  'deskPrefs 导出 normalizePrefs / clampPos')
const n1 = prefs.normalizePrefs({ autoStart: true, floatWindow: 'yes', bubble: 1, bubbleExpanded: false, bubblePos: { x: 10.6, y: 20.3 } })
ok(n1.autoStart === true && n1.floatWindow === false && n1.bubble === false && n1.bubblePos.x === 11 && n1.bubblePos.y === 20,
  'normalizePrefs 真跑：只认布尔 true，非布尔回 false，坐标取整')
const n2 = prefs.normalizePrefs({ bubblePos: { x: 'x', y: 5 } })
ok(n2.bubblePos === null, 'normalizePrefs 真跑：非法坐标回 null（不编造位置）')
const dflt = prefs.normalizePrefs(null)
ok(dflt.autoStart === false && dflt.floatWindow === false && dflt.bubble === false,
  'normalizePrefs 真跑：空输入默认全关（新用户不被打扰）')
// 位置钳制：拖到屏幕外要被拉回工作区
const c1 = prefs.clampPos({ x: -100, y: -50, w: 72, h: 72 }, { x: 0, y: 0, width: 1920, height: 1080 })
ok(c1.x === 0 && c1.y === 0, 'clampPos 真跑：拖到左上角负值被钳制到 (0,0)')
const c2 = prefs.clampPos({ x: 9999, y: 9999, w: 320, h: 420 }, { x: 0, y: 0, width: 1920, height: 1080 })
ok(c2.x === 1600 && c2.y === 660, 'clampPos 真跑：拖到右下角超界被钳制到工作区边缘')
// load 真跑：文件不存在 → 全关 + ok:true；坏 JSON → 全关 + reason
const memFs = {
  existsSync: () => false,
  readFileSync: () => { throw new Error('should not read') },
  mkdirSync: () => {}, writeFileSync: () => {}, renameSync: () => {}
}
const missing = prefs.loadPrefs('x.json', memFs, path)
ok(missing.ok === true && missing.data.bubble === false, 'loadPrefs 真跑：文件不存在 → 默认全关')
const badFs = Object.assign({}, memFs, { existsSync: () => true, readFileSync: () => '{坏 JSON' })
const bad = prefs.loadPrefs('x.json', badFs, path)
ok(bad.ok === false && bad.data.bubble === false && /默认关闭/.test(bad.reason),
  'loadPrefs 真跑：坏 JSON → 全关且给出 reason（fail-closed）')

console.log('\n=== B. 开机自启 autoLaunch（真跑，可注入 app）===')
ok(autoSrc.length > 1500, 'autoLaunch 源码非空（先自证非空）')
const al = loadCJS(autoSrc)
ok(al && typeof al.buildLoginSettings === 'function' && typeof al.applyLoginItem === 'function',
  'autoLaunch 导出 buildLoginSettings / applyLoginItem')
ok(al.isSupported('win32') === true && al.isSupported('darwin') === true && al.isSupported('linux') === false,
  'isSupported 真跑：仅 Windows / macOS 支持，Linux 不支持')
const winPackaged = al.buildLoginSettings({ enabled: true, platform: 'win32', packaged: true })
ok(winPackaged.supported && winPackaged.settings.openAtLogin === true && winPackaged.settings.path === undefined,
  'buildLoginSettings 真跑：打包态 Windows 只写 openAtLogin，用安装 exe')
const winDev = al.buildLoginSettings({ enabled: true, platform: 'win32', packaged: false, execPath: 'C:\\electron.exe', appDir: 'D:\\app' })
ok(winDev.settings.path === 'C:\\electron.exe' && Array.isArray(winDev.settings.args) && winDev.settings.args[0] === 'D:\\app',
  'buildLoginSettings 真跑：开发态带 exe 路径 + 应用目录（防开机只起空 Electron）')
const linux = al.buildLoginSettings({ enabled: true, platform: 'linux', packaged: true })
ok(linux.supported === false && linux.settings.openAtLogin === false && /不支持/.test(linux.reason),
  'buildLoginSettings 真跑：Linux 不支持 → 关且给原因')
const noPath = al.buildLoginSettings({ enabled: true, platform: 'win32', packaged: false })
ok(noPath.settings.openAtLogin === false && /缺少/.test(noPath.reason),
  'buildLoginSettings 真跑：开发态缺路径 → 拒绝，不假装成功')
// 假 app：写入成功 + 回读 true
const fakeAppOk = {
  platform: 'win32',
  setLoginItemSettings(s) { this._last = s; this._cur = s.openAtLogin },
  getLoginItemSettings() { return { openAtLogin: this._cur === true } }
}
;(async () => {
  const applied = await al.applyLoginItem(fakeAppOk, true, { platform: 'win32', packaged: true })
  ok(applied.ok === true && applied.enabled === true, 'applyLoginItem 真跑：写入+回读一致 → 成功')
  // 假 app：系统拒绝写入（回读仍 false）→ fail-closed
  const fakeAppDenied = {
    platform: 'win32',
    setLoginItemSettings() { /* 静默拒绝 */ },
    getLoginItemSettings() { return { openAtLogin: false } }
  }
  const denied = await al.applyLoginItem(fakeAppDenied, true, { platform: 'win32', packaged: true })
  ok(denied.ok === false && denied.enabled === false && /未允许|拦截/.test(denied.reason),
    'applyLoginItem 真跑：写入被系统拒绝 → fail-closed 且给原因')
  const readBack = await al.readLoginItem(fakeAppOk, { platform: 'win32', packaged: true })
  ok(readBack.ok === true && readBack.enabled === true, 'readLoginItem 真跑：回显真实状态')
  const readNoApi = await al.readLoginItem({}, { platform: 'win32' })
  ok(readNoApi.ok === false && /非桌面/.test(readNoApi.reason), 'readLoginItem 真跑：无接口 → 如实失败，不假装关闭')

  // 回归：Electron 新版 getLoginItemSettings() 结构变更（实测 win32 / 开发态自定义 path）
  // 真实返回里 openAtLogin 恒 false，真值在 launchItems[].enabled / executableWillLaunchAtLogin。
  const NEW_ITEM = { name: 'electron.app.Electron', path: 'C:\\electron.exe', args: ['D:\\app'], scope: 'user', enabled: true }
  const newRead = { launchItems: [NEW_ITEM], executableWillLaunchAtLogin: true, openAtLogin: false }
  ok(al.readOpenAtLogin(newRead, { execPath: 'C:\\electron.exe' }) === true,
    'readOpenAtLogin 真跑：新版 openAtLogin=false 但 launchItems.enabled=true → 判定开启')
  ok(al.readOpenAtLogin({ launchItems: [], executableWillLaunchAtLogin: false, openAtLogin: false }, { execPath: 'C:\\electron.exe' }) === false,
    'readOpenAtLogin 真跑：新版关闭态 → 判定关闭')
  ok(al.readOpenAtLogin({ launchItems: [{ path: 'C:\\other.exe', enabled: true }], executableWillLaunchAtLogin: false, openAtLogin: false }, { execPath: 'C:\\electron.exe' }) === false,
    'readOpenAtLogin 真跑：launchItems 命中别的程序 → 不误判为自己已开启')
  ok(al.readOpenAtLogin({ openAtLogin: true }, {}) === true,
    'readOpenAtLogin 真跑：旧版只返回 openAtLogin → 向后兼容')
  const fakeAppNew = {
    platform: 'win32',
    setLoginItemSettings(s) { this._on = s.openAtLogin === true },
    getLoginItemSettings() {
      return {
        launchItems: [{ name: 'electron.app.Electron', path: 'C:\\electron.exe', args: ['D:\\app'], enabled: this._on === true }],
        executableWillLaunchAtLogin: this._on === true,
        openAtLogin: false
      }
    }
  }
  const appliedNew = await al.applyLoginItem(fakeAppNew, true, { platform: 'win32', packaged: false, execPath: 'C:\\electron.exe', appDir: 'D:\\app' })
  ok(appliedNew.ok === true && appliedNew.enabled === true,
    'applyLoginItem 真跑：新版返回结构写入后回读成功（不再误判"系统未允许"）')

  console.log('\n=== C. 浮窗纯逻辑 orbCore（TS 真编译 + 真跑）===')
  ok(orbCoreSrc.length > 800, 'orbCore 源码非空（先自证非空）')
  if (ts) {
    const js = ts.transpileModule(orbCoreSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 } }).outputText
    const core = loadCJS(js)
    const st = core.normalizeOrbState({ expanded: true, floating: 1, bubble: 'yes' })
    ok(st.expanded === true && st.floating === false && st.bubble === false, 'normalizeOrbState 真跑：非布尔回 false')
    // mybot/check 真实结构（server/src/actions/settings.js）：{ hasBot, activeBot:{nickname,appId}, totalBots }
    const infoOk = core.buildOrbInfo({ ok: true, data: { pendingEvents: 3 } },
      { ok: true, data: { hasBot: true, activeBot: { nickname: 'BOT', appId: '1903408736' }, totalBots: 1 } })
    ok(infoOk.pending === 3 && infoOk.botName === 'BOT' && /3 项待办/.test(infoOk.summary),
      'buildOrbInfo 真跑：真值正确生成为人话摘要（机器人名取 activeBot.nickname）')
    // 回归：已配置机器人但顶层无 nickname（真实返回就是这样），不能再误报「未配置」
    const infoConfigured = core.buildOrbInfo({ ok: true, data: {} },
      { ok: true, data: { hasBot: true, activeBot: { nickname: '花园助手', appId: '1903408736' }, totalBots: 1 } })
    ok(infoConfigured.botName === '花园助手',
      'buildOrbInfo 回归：服务端真实结构下已配置机器人正确显示昵称（修复"已配置却显示未配置"）')
    const infoAppIdFallback = core.buildOrbInfo({ ok: true, data: {} },
      { ok: true, data: { hasBot: true, activeBot: { nickname: '', appId: '1903408736' } } })
    ok(infoAppIdFallback.botName === '1903408736',
      'buildOrbInfo 兜底：有机器人但没昵称时回落 AppID，不误报未配置')
    const infoNoBot = core.buildOrbInfo({ ok: true, data: {} },
      { ok: true, data: { hasBot: false, activeBot: null, totalBots: 0 } })
    ok(infoNoBot.botName === '', 'buildOrbInfo 真跑：确实没配置时保持未配置')
    const infoFail = core.buildOrbInfo({ ok: false }, { ok: false })
    ok(infoFail.ok === false && infoFail.pending === null && /无法获取/.test(infoFail.summary),
      'buildOrbInfo 真跑：后端失败 → 缺省文案，不编造数字')
    const infoPartial = core.buildOrbInfo({ ok: true, data: {} }, { ok: true, data: {} })
    ok(infoPartial.pending === null && /暂不可用/.test(infoPartial.summary),
      'buildOrbInfo 真跑：缺字段 → 暂不可用，不回退成 0')
    ok(core.ORB_SHORTCUTS.length >= 4 && core.safeShortcutPath('/dashboard') === '/dashboard' && core.safeShortcutPath('https://evil.com') === '',
      '快捷入口白名单真跑：合法路由放行，站外 URL 拒绝')
  } else ok(false, 'typescript 不可用，orbCore 无法真编译')

  console.log('\n=== D. IPC 双向锁（preload ↔ 主进程）===')
  // desk/navigate 是主进程→主窗口的 send 事件（不是 invoke/handle），单独在下方校验
  const preloadChannels = ['desk/state', 'desk/set', 'orb/move', 'orb/toggle', 'orb/close', 'orb/navigate']
  const bridgeNames = ['deskState', 'deskSet', 'onDeskNavigate', 'orbMove', 'orbToggle', 'orbClose', 'orbNavigate', 'onOrbState']
  ok(preloadChannels.length >= 6, '提取 ' + preloadChannels.length + ' 个桌面通道（先自证非空）')
  for (const ch of preloadChannels) {
    ok(new RegExp("ipcMain\\.handle\\(\\s*'" + ch.replace(/\//g, '\\/') + "'").test(mainSrc), '主进程注册 handler：' + ch)
  }
  for (const nm of bridgeNames) {
    ok(preloadSrc.indexOf(nm + ':') >= 0, 'preload 暴露桥接：' + nm)
  }
  ok(/event\.sender === orbWindow\.webContents/.test(mainSrc), 'orb 通道有来源校验（只认悬浮球自己的渲染进程）')
  ok(/deskGuard\(event\)/.test(mainSrc) && /fromMain|fromOrb/.test(mainSrc), 'desk 通道有来源校验（主窗口/浮窗）')
  ok(/mainWindow\.webContents\.send\('desk\/navigate'/.test(mainSrc) && /ipcRenderer\.on\('desk\/navigate'/.test(preloadSrc) && /onDeskNavigate/.test(appTxs),
    '浮窗导航 → 主进程 send → preload 转发 → App 监听，链路闭合')

  console.log('\n=== E. 渲染层接线（main / App / 设置页 / 浮窗页）===')
  ok(/win=orb/.test(mainTxs) && /OrbPage/.test(mainTxs), 'main.tsx 按 ?win=orb 分流到浮窗页（不加载整站路由）')
  ok(/orbCssSrc|orb\.css/.test(orbPageSrc) || /from '\.\/orb\.css'/.test(orbPageSrc), '浮窗页引入独立样式')
  ok(orbCssSrc.length > 800 && /\.orb-ball/.test(orbCssSrc) && /\.orb-panel/.test(orbCssSrc),
    '浮窗样式含球态 / 面板态两套视觉（先自证非空）')
  ok(/orbMove\(\{ dx, dy \}\)/.test(orbPageSrc), '拖拽用相对位移（防窗口移动后 screenX 漂移）')
  ok(/drag\.current\.moved/.test(orbPageSrc), '区分点击与拖拽（拖完不误触展开）')
  ok(/call\('dashboard\/overview'/.test(orbPageSrc) && /call\('mybot\/check'/.test(orbPageSrc),
    '重要信息来自真实 action（dashboard/overview + mybot/check）')
  ok(/setInterval\(loadInfo, 60000\)/.test(orbPageSrc), '重要信息 60 秒自动刷新')
  // 悬浮球 logo：真源文件存在 + 球态/面板都渲染 img（不靠内联 SVG 的 B 字）
  const logoPath = path.join(D, 'assets/botbuddy-logo.jpg')
  const logoExists = fs.existsSync(logoPath) && fs.statSync(logoPath).size > 2048
  ok(logoExists, 'logo 真源文件存在且非空（desktop/src/assets/botbuddy-logo.jpg）')
  ok(/import orbLogo from '@\/assets\/botbuddy-logo\.jpg'/.test(orbPageSrc),
    '浮窗页以 Vite 资源方式导入 logo（相对路径打包，file:// 可加载）')
  ok(/className="orb-logo"[^>]*src=\{orbLogo\}/.test(orbPageSrc) && /className="orb-logo-mini"[^>]*src=\{orbLogo\}/.test(orbPageSrc),
    '球态与面板标题都渲染 logo 图片（不是 brand 字形图标）')
  ok(!/name="brand"/.test(orbPageSrc), '旧的 brand 字形图标已从浮窗页移除')
  ok(/draggable=\{false\}/.test(orbPageSrc), 'logo 图片禁用原生拖拽（不干扰自定义拖拽）')
  ok(/\.orb-logo\s*\{/.test(orbCssSrc) && /object-fit:\s*cover/.test(orbCssSrc) && /border-radius:\s*50%/.test(orbCssSrc),
    '球态 logo 圆形裁切铺满（object-fit + 50% 圆角）')
  ok(fs.existsSync(path.join(D, 'vite-env.d.ts')) && /vite\/client/.test(read(path.join(D, 'vite-env.d.ts'))),
    '图片导入有 vite/client 类型声明（tsc 不报错）')
  const deskKeys = ['autoStart', 'bubble', 'floatWindow']
  ok(deskKeys.every(k => settingsSrc.indexOf("'" + k + "'") >= 0), '设置页含三个开关文案')
  ok(/deskState\(\)/.test(settingsSrc) && /api\.deskSet\(key, value\)/.test(settingsSrc), '设置页真实调用回读与写入')
  ok(/data-key="autoStart"/.test(settingsSrc) && /data-key="bubble"/.test(settingsSrc) && /data-key="floatWindow"/.test(settingsSrc),
    '三个开关都绑定 data-key 事件')
  ok(/失败后重新回读真实状态/.test(settingsSrc) && /this\.loadDesk\(\)/.test(settingsSrc), '写入失败回滚：重新回读真实状态')
  ok(/仅桌面客户端/.test(settingsSrc) && /desk\.isElectron/.test(settingsSrc), '浏览器预览有降级提示')
  ok(!/platformAdmin|passwordHash/.test(settingsSrc.slice(settingsSrc.indexOf('desk:'), settingsSrc.indexOf('addForm:'))),
    '桌面设置区无敏感字段')

  console.log('\n=== F. 反模式锁（变异翻红）===')
  // 检测器：默认全关必须每个布尔都是 false
  const hasFullDefaults = (s) => /autoStart:\s*false[\s\S]{0,120}floatWindow:\s*false[\s\S]{0,120}bubble:\s*false/.test(s)
  ok(hasFullDefaults(prefsSrc), '默认全关检测器：当前源码命中')
  ok(!hasFullDefaults('const DEFAULT = { autoStart: true, floatWindow: false, bubble: false }'),
    '变异翻红：把 autoStart 默认改成 true 必须被抓到')
  const hasGuard = (s) => /event\.sender === orbWindow\.webContents/.test(s)
  ok(hasGuard(mainSrc) && !hasGuard("ipcMain.handle('orb/move', async (event, d) => { orbWindow.setPosition(0,0) })"),
    '来源校验检测器：变异掉来源判断必须被抓到')
  const hasNoFabricate = (s) => /pending === null \? '待办事件数暂不可用'/.test(s)
  ok(hasNoFabricate(orbCoreSrc) && !hasNoFabricate("return { pending: pending || 0 }"),
    '不编造检测器：把缺省改成 || 0 必须被抓到')
  // 机器人名必须从 activeBot.nickname 取；改回顶层 nickname（旧 bug）必须被抓到
  const hasActiveBotName = (s) => /bc\.activeBot[\s\S]{0,120}active\.nickname[\s\S]{0,120}botName/.test(s)
  ok(hasActiveBotName(orbCoreSrc) && !hasActiveBotName("const botName = bc.nickname || ''"),
    '机器人名检测器：改回顶层 nickname（已配置却显示未配置的旧 bug）必须被抓到')
  const hasNewFields = (s) => /launchItems/.test(s) && /executableWillLaunchAtLogin/.test(s)
  ok(hasNewFields(autoSrc), '新版字段检测器：autoLaunch 当前源码命中')
  ok(!hasNewFields("return read.openAtLogin === true"),
    '变异翻红：改回只读 openAtLogin（旧误判写法）必须被抓到')
  ok(/prefs\.autoStart !== al\.enabled/.test(mainSrc),
    '状态纠偏锁：desk/state 以系统真实状态纠正本地偏好（防界面假关）')

  console.log('\n=== G. 结果 ===')
  console.log('  通过 ' + pass + ' / ' + (pass + fail))
  if (fail) { console.log('  ❌ 失败 ' + fail + ' 项'); process.exit(1) }
  console.log('  ✅ 桌面增强守卫全部通过')
})().catch(e => { console.error('守卫异常：', e); process.exit(1) })
