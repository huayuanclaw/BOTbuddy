// 临时：带 CDP 调试端口启动 Electron（宿主会注入 ELECTRON_RUN_AS_NODE，必须清掉）
// 端口默认 9222，可用 CDP_PORT 覆盖（旧实例的 devtools 端口有时会短暂占着 9222）
const { spawn } = require('child_process')
const path = require('path')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const exe = path.join(__dirname, '..', 'desktop', 'node_modules', 'electron', 'dist', 'electron.exe')
const child = spawn(exe, [path.join(__dirname, '..', 'desktop'), '--remote-debugging-port=' + (process.env.CDP_PORT || '9222')], {
  cwd: path.join(__dirname, '..', 'desktop'),
  env,
  stdio: 'inherit',
  detached: false
})
child.on('error', e => { console.error('spawn error:', e.message); process.exit(1) })
console.log('electron pid =', child.pid)
// 启动器保活；Electron 退出则随之退出
child.on('exit', c => { console.log('electron exited', c); process.exit(c) })
