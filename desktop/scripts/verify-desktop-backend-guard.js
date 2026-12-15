'use strict'
// 守卫：桌面程序必须「自带后端」——后端进程死掉时不能只剩一句「网络请求失败」。
//
// 背景（真实故障）：后端原先只由 launch.bat 顺手拉起，进程被杀后已经开着的窗口
// 没有任何自愈手段，用户看到的是「网络请求失败」+「我的机器人 (0)」，
// 极易被误判成「数据丢了 / 账号被清了」。
//
// 用法：node desktop/scripts/verify-desktop-backend-guard.js
const fs = require('fs')
const path = require('path')

const DESKTOP = path.join(__dirname, '..')
const R = (p) => fs.readFileSync(path.join(DESKTOP, p), 'utf8')

let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name) } else { fail++; console.log('  ❌ ' + name + (detail ? ' → ' + detail : '')) }
}

// 字符串感知的注释剥离（正则剥注释会把 '*/*' 之类吃掉，本项目踩过）
function stripComments(src) {
  let out = ''
  let i = 0
  let st = 'code'
  let quote = ''
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    if (st === 'code') {
      if (c === '"' || c === "'" || c === '`') { st = 'str'; quote = c; out += c; i++; continue }
      if (c === '/' && n === '/') { st = 'line'; i += 2; continue }
      if (c === '/' && n === '*') { st = 'block'; i += 2; continue }
      out += c; i++; continue
    }
    if (st === 'str') {
      out += c
      if (c === '\\') { out += src[i + 1] || ''; i += 2; continue }
      if (c === quote) st = 'code'
      i++; continue
    }
    if (st === 'line') { if (c === '\n') { st = 'code'; out += c } i++; continue }
    if (st === 'block') { if (c === '*' && n === '/') { st = 'code'; i += 2; continue } i++; continue }
  }
  return out
}

console.log('=== A. 守护模块存在且接口齐全 ===')
const backendSrc = R('electron/backend.js')
ok('electron/backend.js 存在', backendSrc.length > 500)
for (const fn of ['ensure', 'startWatch', 'stopWatch', 'httpHealth']) {
  ok('导出 ' + fn, new RegExp('module\\.exports[\\s\\S]*\\b' + fn + '\\b').test(backendSrc) ||
    new RegExp('function ' + fn + '\\b|const ' + fn + '\\s*=').test(backendSrc))
}
ok('数据库先于后端（禁内存库假象）', backendSrc.indexOf("name: 'mongo'") < backendSrc.indexOf("name: 'api'"))
ok('端口被别的程序占用时如实报错（不硬起第二个）', /端口 .* 已被其他程序占用/.test(backendSrc))

console.log('\n=== B. 主进程：开窗前先确保后端 ===')
const mainSrc = stripComments(R('electron/main.js'))
const ensureCall = mainSrc.indexOf('await backend.ensure')
const createCall = mainSrc.indexOf('createWindow()', mainSrc.indexOf('whenReady'))
ok('whenReady 里调用了 backend.ensure', ensureCall > 0)
ok('ensure 在 createWindow 之前（先就绪再开窗）', ensureCall > 0 && createCall > 0 && ensureCall < createCall,
  'ensure@' + ensureCall + ' createWindow@' + createCall)
ok('启动了运行中探活', /backend\.startWatch\(\)/.test(mainSrc))
ok('退出时停掉探活定时器', /backend\.stopWatch\(\)/.test(mainSrc))
ok('注册了 backend/ensure IPC（供界面重试）', /ipcMain\.handle\(\s*'backend\/ensure'/.test(mainSrc))
ok('启动失败要弹窗说明（不许静默）', /dialog\.showMessageBox/.test(mainSrc))

console.log('\n=== C. preload 暴露重试通道 ===')
const preSrc = R('electron/preload.js')
ok('暴露 ensureBackend', /ensureBackend\s*:/.test(preSrc) && /backend\/ensure/.test(preSrc))

console.log('\n=== D. 前端：连接失败才重试，且只重试一次 ===')
const apiSrc = stripComments(R('src/lib/api.ts'))
ok('有 reviveBackend 实现', /async function reviveBackend/.test(apiSrc))
ok('只在 fetch 抛错分支里请后端重生', /catch[\s\S]{0,400}reviveBackend\(\)/.test(apiSrc))
const retryCount = (apiSrc.match(/await post\(/g) || []).length
ok('提交只重放一次（post 调用 ≤2 处）', retryCount > 0 && retryCount <= 2, 'post 调用 ' + retryCount + ' 处')
ok('提示文案指向真实日志文件', /backend-supervisor\.log/.test(apiSrc))

console.log('\n=== E. 自证：注释剥离没把代码吃光 ===')
const rawMain = R('electron/main.js')
const ratio = mainSrc.length / rawMain.length
ok('剥离后保留 ≥60% 字符', ratio >= 0.6, (ratio * 100).toFixed(0) + '%')
ok('剥离后仍能看到 createWindow 定义', /function createWindow\s*\(/.test(mainSrc))

console.log('\n=== F. 结果 ===')
console.log('  通过 ' + pass + ' / ' + (pass + fail))
if (fail) { console.log('  ❌ 有 ' + fail + ' 项未通过'); process.exit(1) }
console.log('  ✅ 后端守护守卫全部通过')
