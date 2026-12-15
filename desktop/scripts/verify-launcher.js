'use strict'
// 启动器冒烟：真的用 cmd.exe 双击等价地跑一遍 bat，确认静默链路真的执行。
// 判据不是「文件存在」，而是 launch.log 出现 VBS 写下的静默启动标记行。
// 历史背景：旧 bat 是 LF + UTF-8 中文，cmd 按 GBK 解析错位 => 双击没反应；
// 现在生成器强制 CRLF + 纯 ASCII，并转发到 VBS 隐藏控制台。
// 用法：node scripts/verify-launcher.js
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const os = require('os')

const ROOT = path.join(__dirname, '..', '..')
const BAT = path.join(ROOT, 'launch.bat')
const VBS = path.join(ROOT, 'launch.vbs')
const DESKTOP_BAT = path.join(os.homedir(), 'Desktop', 'BOTbuddy.bat')
const LOG = path.join(ROOT, 'data', 'launch.log')

function logText() {
  try { return fs.readFileSync(LOG, 'utf8') } catch (e) { return '' }
}
function asciiOf(file) {
  try { return fs.readFileSync(file).toString('ascii') } catch (e) { return '' }
}

const before = logText()
const t0 = Date.now()
let out = ''

const p = spawn(process.env.COMSPEC || 'cmd.exe', ['/c', BAT], {
  cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
})
p.stdout.on('data', (d) => { out += d.toString('utf8') })
p.stderr.on('data', (d) => { out += d.toString('utf8') })

const timer = setTimeout(() => { try { p.kill() } catch (e) {} }, 60000)

p.on('close', (code) => {
  clearTimeout(timer)
  // start "" wscript.exe ... 是异步的：等一下再读 VBS 写下的标记行
  setTimeout(() => {
    const after = logText()
    const secs = ((Date.now() - t0) / 1000).toFixed(1)
    const batSrc = asciiOf(BAT)
    const deskSrc = asciiOf(DESKTOP_BAT)
    const added = after.slice(before.length)
    const checks = [
      ['bat 存在', fs.existsSync(BAT)],
      ['bat 是 CRLF', fs.readFileSync(BAT).includes(Buffer.from('\r\n'))],
      ['bat 纯 ASCII', fs.readFileSync(BAT).every(function (x) { return x < 128 })],
      ['bat 转发到 wscript + launch.vbs', /wscript\.exe\s+"/i.test(batSrc) && batSrc.indexOf('launch.vbs') >= 0],
      ['bat 不再走 node 启动器', !/launch-app\.js|node\.exe/i.test(batSrc)],
      ['launch.vbs 存在', fs.existsSync(VBS)],
      ['桌面 BOTbuddy.bat 同步为静默入口', /wscript\.exe\s+"/i.test(deskSrc) && deskSrc.indexOf('launch.vbs') >= 0],
      ['静默入口真的跑了（launch.log 有新标记行）',
        added.indexOf('silent launch (VBS -> Electron)') >= 0],
      ['退出码 0', code === 0]
    ]
    let bad = 0
    checks.forEach(function (c) {
      if (!c[1]) bad++
      console.log((c[1] ? '  [ok] ' : '  [FAIL] ') + c[0])
    })
    console.log('--- bat 输出 ---')
    console.log(out.trim() || '(空)')
    console.log('--- 结果 ---')
    console.log(bad === 0 ? '通过 (' + secs + 's)' : '失败 ' + bad + ' 项 (' + secs + 's)')
    process.exit(bad ? 1 : 0)
  }, 1500)
})
