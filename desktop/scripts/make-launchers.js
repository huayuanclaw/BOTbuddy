'use strict'
// 生成静默启动入口：项目内 launch.bat + 桌面 BOTbuddy.bat，均转发到 launch.vbs。
//
// 为什么不用 Write 直接写 .bat：Write 出来是 LF 换行 + UTF-8 中文，
// cmd 在 GBK 代码页下解析 UTF-8 中文字节会错位，轻则乱码重则吞掉引号/换行，
// 表现就是「双击没反应」。这里强制 CRLF + 纯 ASCII，从根上避开。
//
// 为什么改成 VBS：旧 bat 走 node.exe scripts/launch-app.js，cmd 必然常驻一个
// 黑色控制台窗口。Electron 主进程自带 backend.ensure()（Mongo + API）与原生
// 错误弹窗，控制台那层是历史冗余。VBS 用 Run(..., 0, False) 隐藏启动，
// 只弹真正的桌面窗口。
//
// 用法：node scripts/make-launchers.js
const fs = require('fs')
const path = require('path')
const os = require('os')

const CRLF = '\r\n'
const DESKTOP_DIR = path.join(__dirname, '..')
const ROOT = path.join(DESKTOP_DIR, '..')
const VBS = path.join(ROOT, 'launch.vbs')

function buildBat(vbsTarget) {
  const lines = [
    '@echo off',
    'chcp 65001 >nul',
    'title BOTbuddy',
    'rem Silent launch: VBS starts Electron directly, no console window.',
    'start "" wscript.exe "' + vbsTarget + '"',
    'exit /b'
  ]
  return lines.join(CRLF) + CRLF
}

const targets = [
  { file: path.join(ROOT, 'launch.bat'), vbs: '%~dp0launch.vbs' },
  { file: path.join(os.homedir(), 'Desktop', 'BOTbuddy.bat'), vbs: VBS }
]

let bad = 0
targets.forEach(function (t) {
  fs.writeFileSync(t.file, buildBat(t.vbs), 'ascii')
  const b = fs.readFileSync(t.file)
  const okCrlf = b.includes(Buffer.from('\r\n'))
  const okAscii = b.every(function (x) { return x < 128 })
  const okSilent = /wscript\.exe\s+"/i.test(b.toString('ascii')) &&
    b.toString('ascii').indexOf('launch.vbs') >= 0
  const okNoNode = !/launch-app\.js|node\.exe/i.test(b.toString('ascii'))
  if (!okCrlf || !okAscii || !okSilent || !okNoNode) bad++
  console.log('[launcher] ' + t.file + ' | ' + b.length + 'B | CRLF=' + okCrlf +
    ' | ASCII=' + okAscii + ' | silent=' + okSilent + ' | noNode=' + okNoNode +
    ' | ' + (okCrlf && okAscii && okSilent && okNoNode ? 'OK' : 'FAIL'))
})
console.log('[launcher] VBS entry: ' + VBS + ' | ' + (fs.existsSync(VBS) ? 'OK' : 'MISSING'))
if (!fs.existsSync(VBS)) bad++
process.exit(bad ? 1 : 0)
