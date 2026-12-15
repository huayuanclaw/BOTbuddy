'use strict'
// BOTbuddy 静默启动守卫
// 锁定：默认入口不再弹出控制台窗口，直接拉起 Electron 桌面窗口。
// Electron 主进程自带 backend.ensure()（MongoDB + API）与原生错误弹窗，
// 因此启动链路不应再经过 node.exe launch-app.js 的控制台。
const fs = require('fs')
const path = require('path')
const os = require('os')

const ROOT = path.join(__dirname, '..')
const VBS_PATH = path.join(ROOT, 'launch.vbs')
const BAT_PATH = path.join(ROOT, 'launch.bat')
const DESKTOP_BAT = path.join(os.homedir(), 'Desktop', 'BOTbuddy.bat')
const GENERATOR = path.join(ROOT, 'desktop', 'scripts', 'make-launchers.js')
const VBS = fs.readFileSync(VBS_PATH, 'utf8')
const BAT = fs.readFileSync(BAT_PATH, 'utf8')
const DESK_BAT = fs.readFileSync(DESKTOP_BAT, 'utf8')
const GEN = fs.readFileSync(GENERATOR, 'utf8')
const MAIN = fs.readFileSync(path.join(ROOT, 'desktop', 'electron', 'main.js'), 'utf8')

let pass = 0
let fail = 0
function ok(name, cond, info) {
  if (cond) { pass++; console.log('✓ ' + name) }
  else { fail++; console.log('✗ ' + name + (info === undefined ? '' : ' → ' + JSON.stringify(info))) }
}
function section(t) { console.log('\n--- ' + t + ' ---') }

// ── A. VBS 静默入口 ──────────────────────────────────────────────
section('A VBS 静默入口契约')
ok('A1 launch.vbs 存在且非空', VBS.length > 200)
ok('A2 Run 以正常窗口(SW_SHOWNORMAL=1) + 不等待方式启动',
  /sh\.Run\s+cmdLine\s*,\s*1\s*,\s*False/i.test(VBS))
ok('A2b 禁止 SW_HIDE(0)：会让 Electron 首启有进程无窗口，须二次双击才显示',
  !/sh\.Run\s+cmdLine\s*,\s*0\s*,/i.test(VBS))
ok('A3 清理宿主注入的 ELECTRON_RUN_AS_NODE',
  /Environment\("PROCESS"\)\.Remove\s+"ELECTRON_RUN_AS_NODE"/i.test(VBS))
ok('A4 不经过 node.exe / launch-app.js（否则必弹控制台）',
  !/node\.exe|launch-app\.js/i.test(VBS))
ok('A5 直连 Electron 可执行文件',
  /node_modules\\electron\\dist\\electron\.exe/i.test(VBS))
ok('A6 Electron 之前的失败分支用 MsgBox 且 Quit',
  /FileExists\(distIndex\)/i.test(VBS) && /FileExists\(electronExe\)/i.test(VBS) &&
  /MsgBox/i.test(VBS) && /WScript\.Quit\s+1/i.test(VBS))
ok('A7 以脚本自身位置定位项目根，不硬编码盘符',
  /GetParentFolderName\(WScript\.ScriptFullName\)/i.test(VBS) && !/[A-Z]:\\/.test(VBS))
ok('A8 把 desktop 目录作为 app path 传给 Electron',
  /cmdLine\s*=[\s\S]{0,120}desktopDir/.test(VBS))
ok('A9 启动前写 launch.log 标记（冒烟守卫可证明真执行）',
  /silent launch \(VBS -> Electron\)/.test(VBS) && /OpenTextFile\(logPath,\s*8,\s*True\)/.test(VBS))

// ── B. bat 兼容转发 ──────────────────────────────────────────────
section('B launch.bat 兼容转发')
ok('B1 转发到 wscript.exe + launch.vbs', /wscript\.exe\s+"%~dp0launch\.vbs"/i.test(BAT))
ok('B2 不再调用 node.exe / launch-app.js', !/node\.exe|launch-app\.js/i.test(BAT))
ok('B3 无 pause（隐藏后不能挂住等输入）', !/\bpause\b/i.test(BAT))
ok('B4 转发后立即退出', /exit\s*\/b/i.test(BAT))
ok('B5 桌面 BOTbuddy.bat（用户真入口）同步为静默入口',
  /wscript\.exe\s+"/i.test(DESK_BAT) && /launch\.vbs/i.test(DESK_BAT) &&
  !/node\.exe|launch-app\.js/i.test(DESK_BAT))
const fnBody = (GEN.match(/function buildBat\(vbsTarget\)\s*\{([\s\S]*?)\n\}/) || ['', ''])[1]
const targetsSrc = (GEN.match(/const targets = \[([\s\S]*?)\]/) || ['', ''])[1]
ok('B6 生成器只产静默 bat，不会把 node 控制台写回',
  fnBody.length > 0 && /wscript\.exe\s+"/i.test(fnBody) && /launch\.vbs/i.test(targetsSrc) &&
  !/launch-app\.js|NODE_EXE/i.test(fnBody + targetsSrc))
ok('B7 两个 bat 均为 CRLF + 纯 ASCII（cmd 解析铁律）',
  [BAT_PATH, DESKTOP_BAT].every(function (p) {
    const b = fs.readFileSync(p)
    return b.includes(Buffer.from('\r\n')) && b.every(function (x) { return x < 128 })
  }))

// ── C. 路径与主进程能力真跑（Node 等价模拟 VBS BuildPath）────────
section('C 路径与 Electron 自举能力真跑')
const desktopDir = path.join(ROOT, 'desktop')
const distIndex = path.join(desktopDir, 'dist', 'index.html')
const electronExe = path.join(desktopDir, 'node_modules', 'electron', 'dist', 'electron.exe')
ok('C1 dist/index.html 真实存在', fs.existsSync(distIndex))
ok('C2 electron.exe 真实存在', fs.existsSync(electronExe))
ok('C3 Electron 主进程自带 backend.ensure（可替代 node 启动器的 1/3、2/3）',
  /backend\.ensure\s*\(/.test(MAIN))
ok('C4 后端失败走原生弹窗而非控制台',
  /dialog\.showMessageBox/.test(MAIN) && /boot\.ok/.test(MAIN))
ok('C5 单实例锁仍在（重复双击不会开两个窗口）',
  /app\.requestSingleInstanceLock\(\)/.test(MAIN))
ok('C6 createWindow 首帧就绪后显式 show+focus（SW_HIDE 兜底，首次双击必显）',
  /once\(['"]ready-to-show['"]/.test(MAIN) &&
  /mainWindow\.show\(\)/.test(MAIN) && /mainWindow\.focus\(\)/.test(MAIN))
// C6 真跑：存活窗口 show/focus 各 1 次；已销毁窗口不调用（边界）
const rts = MAIN.match(/mainWindow\.once\(['"]ready-to-show['"], \(\) => \{([\s\S]*?)\n  \}\)/)
if (rts) {
  let shown = 0, focused = 0
  const mwStub = { show: function () { shown++ }, focus: function () { focused++ } }
  new Function('mainWindow', 'windowAlive', rts[1])(mwStub, function () { return true })
  const aliveOk = shown === 1 && focused === 1
  shown = 0; focused = 0
  new Function('mainWindow', 'windowAlive', rts[1])(mwStub, function () { return false })
  ok('C7 ready-to-show 真跑：存活必显示、销毁不误触', aliveOk && shown === 0 && focused === 0)
} else {
  ok('C7 ready-to-show 真跑', false)
}

// ── D. 变异翻红 ──────────────────────────────────────────────────
section('D 变异翻红')
const a2 = /sh\.Run\s+cmdLine\s*,\s*1\s*,\s*False/i
const a2b = /sh\.Run\s+cmdLine\s*,\s*0\s*,/i
const a5 = /node_modules\\electron\\dist\\electron\.exe/i
const b1 = /wscript\.exe\s+"%~dp0launch\.vbs"/i

const mA2 = VBS.replace('sh.Run cmdLine, 1, False', 'sh.Run cmdLine, 1, True')
ok('M1 把 Run 改成等待 → A2 必须翻红', mA2 !== VBS && !a2.test(mA2))

const mA2b = VBS.replace('sh.Run cmdLine, 1, False', 'sh.Run cmdLine, 0, False')
ok('M1b 把 Run 改回 SW_HIDE → A2b 必须翻红（首启无窗口回归）',
  mA2b !== VBS && a2b.test(mA2b) && !a2.test(mA2b))

const mA5 = VBS.replace('node_modules\\electron\\dist\\electron.exe', 'node_modules\\node\\bin\\node.exe')
ok('M2 把 Electron 换成 node.exe → A5 必须翻红', mA5 !== VBS && !a5.test(mA5))

const mB1 = BAT.replace('wscript.exe "%~dp0launch.vbs"', 'node.exe scripts\\launch-app.js')
ok('M3 把 bat 换回 node 启动器 → B1 必须翻红', mB1 !== BAT && !b1.test(mB1))

const mC6 = MAIN.replace("mainWindow.once('ready-to-show', () => {", "mainWindow.once('never-fires', () => {")
ok('M4 去掉 ready-to-show 显式 show → C6 必须翻红',
  mC6 !== MAIN && !/once\(['"]ready-to-show['"]/.test(mC6))

console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL')
process.exit(fail ? 1 : 0)
