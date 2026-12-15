// 守卫：确认 wx.* 仿真层对小程序实际用到的 API 的覆盖情况。
// 运行：node desktop/scripts/verify-wx-shim.js
// 输出：已实现 / 占位(stub) / 缺失 三类清单，缺失项视为阻断。
const fs = require('fs')
const path = require('path')

const shimPath = path.join(__dirname, '../src/wx/index.ts')
const src = fs.readFileSync(shimPath, 'utf8')

// 小程序实际用到的 wx.* API（来自 miniprogram 全量 grep 统计，取前 40）
const USED = [
  'showToast', 'showModal', 'hideLoading', 'showLoading', 'navigateTo', 'setClipboardData',
  'getStorageSync', 'stopPullDownRefresh', 'setStorageSync', 'cloud', 'removeStorageSync',
  'navigateBack', 'showActionSheet', 'vibrateShort', 'reLaunch', 'pageScrollTo',
  'getClipboardData', 'hideToast', 'vibrateLong', 'previewImage', 'createSelectorQuery',
  'chooseMedia', 'chooseImage', 'shareFileMessage', 'saveFileToDisk', 'getWindowInfo',
  'getSystemInfoSync', 'getRecorderManager', 'createInnerAudioContext', 'switchTab',
  'setNavigationBarTitle', 'requestAnimationFrame', 'redirectTo', 'getFileInfo',
  'getFileSystemManager', 'onThemeChange', 'getAppBaseInfo', 'request'
]

function isImplemented(name) {
  // wx 对象里以「方法简写 name(」「键值 name:」「赋值 name =」出现都算已实现（含委托到 bridge 的）
  const re = new RegExp('\\b' + name + '\\s*[(:=]')
  if (re.test(src)) return true
  // cloud.callFunction 单独实现
  if (name === 'cloud') return /cloud\s*:\s*\{/.test(src)
  return false
}
function isStubbed(name) {
  // 通过 stub('name') 占位
  return new RegExp("stub\\(['\"]" + name + "['\"]\\)").test(src)
}

let implemented = [], stubbed = [], missing = []
for (const a of USED) {
  if (isImplemented(a)) implemented.push(a)
  else if (isStubbed(a)) stubbed.push(a)
  else missing.push(a)
}

console.log('已实现 (' + implemented.length + '):', implemented.join(', '))
console.log('占位 stub (' + stubbed.length + '):', stubbed.join(', '))
console.log('缺失 (' + missing.length + '):', missing.join(', '))

if (missing.length) {
  console.error('\n[FAIL] 存在未实现的 wx API（既未实现也未 stub）：' + missing.join(', '))
  process.exit(1)
}
console.log('\n[PASS] 所有被用到的 wx.* API 均有实现或已知占位。')
