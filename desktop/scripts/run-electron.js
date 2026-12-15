// Electron 启动器：修复宿主/CI 注入 ELECTRON_RUN_AS_NODE=1 导致 Electron 退化为纯 Node、
// 主进程里 app 为 undefined 然后秒退的问题（现象：`npx electron .` 立刻报
// "Cannot read properties of undefined (reading 'isPackaged')"）。
// 用法：node scripts/run-electron.js  （由 npm run electron:dev 调用）
const { spawn } = require('child_process')
const path = require('path')

const electronPath = require('electron')
if (typeof electronPath !== 'string') {
  console.error('[fatal] 当前进程已在 Electron 内，请用 npm run electron:dev 或直接运行 electron 可执行文件。')
  process.exit(1)
}

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE // 关键：不清掉就变成 node 跑主进程

const args = [path.join(__dirname, '..')]
if (process.env.BOTBUDDY_API_BASE) args.push('--api-base=' + process.env.BOTBUDDY_API_BASE)

const child = spawn(electronPath, args, { stdio: 'inherit', env })
child.on('close', code => process.exit(code === null ? 0 : code))
child.on('error', err => { console.error('[fatal] 启动 Electron 失败:', err.message); process.exit(1) })
