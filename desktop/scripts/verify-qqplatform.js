#!/usr/bin/env node
/* eslint-disable no-console */
// 守卫：QQ 开放平台工作台接入契约
// ---------------------------------------------------------------------------
// 判据原则（沿用项目铁律）：
//  - 先断言「提取数 > 0」，再断言内容；禁止只靠整页计数 / 固定字符窗；
//  - 白名单与 AppID 提取函数用 vm / require 真跑，不做正则自欺；
//  - 否定断言前先用状态机剔除注释，并自证剔除后源码仍 ≥60%（检测器没失效）；
//  - 注入反例（钓鱼域名、手机号、超长数字）验证 fail-closed。
// ---------------------------------------------------------------------------
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const rel = (p) => path.join(ROOT, p)
const read = (p) => fs.readFileSync(rel(p), 'utf8')

let pass = 0
let fail = 0
function ok(name, cond, note) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (note ? '  → ' + note : '')) }
}

// 状态机剔除 JS/CSS 注释与字符串，供否定断言使用（不是简单正则替换）
function stripComments(src) {
  let out = '', i = 0, state = 'code'
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (state === 'code') {
      if (c === '/' && n === '*') { state = 'block'; i += 2; continue }
      if (c === '/' && n === '/') { state = 'line'; i += 2; continue }
      if (c === '"' || c === "'" || c === '`') { state = 'str'; out += c; i++; continue }
      out += c; i++; continue
    }
    if (state === 'block') { if (c === '*' && n === '/') { state = 'code'; i += 2 } else i++; continue }
    if (state === 'line') { if (c === '\n') { state = 'code'; out += c; i++ } else i++; continue }
    // 字符串：保留内容但跳过转义，避免把字符串里的 /* 当注释
    if (c === '\\') { out += c + (n || ''); i += 2; continue }
    if (c === '"' || c === "'" || c === '`') { state = 'code'; out += c; i++; continue }
    out += c; i++
  }
  return out
}

console.log('\n=== QQ 开放平台工作台接入守卫 ===\n')
const main = read('electron/main.js')
const preload = read('electron/preload.js')
const settings = read('src/pages/settings/Settings.page.tsx')
const css = read('src/global.css')
const serverSettings = fs.readFileSync(path.join(ROOT, '../server/src/actions/settings.js'), 'utf8')

const mainClean = stripComments(main)
const setClean = stripComments(settings)

// S0 检测器自证：剔除注释后仍保留足够源码，否则后面的否定断言全是假绿
ok('S0 自证：main.js 剔注释后 ≥60%', mainClean.length >= main.length * 0.6,
  '比例 ' + (mainClean.length / main.length).toFixed(2))
ok('S0 自证：Settings.page.tsx 剔注释后 ≥60%', setClean.length >= settings.length * 0.6,
  '比例 ' + (setClean.length / settings.length).toFixed(2))

// S1 主进程：webview 开启、来宾最小权限、导航白名单
ok('S1 webviewTag 显式开启', /webviewTag:\s*true/.test(mainClean))
ok('S1 will-attach-webview 强制来宾最小权限',
  /will-attach-webview/.test(mainClean) &&
  /webPreferences\.nodeIntegration\s*=\s*false/.test(mainClean) &&
  /webPreferences\.contextIsolation\s*=\s*true/.test(mainClean))
ok('S1 will-attach-webview 拒绝非白名单 src',
  /will-attach-webview[\s\S]{0,400}qqGuard\.isUrlAllowed\(params\.src\)[\s\S]{0,80}preventDefault/.test(mainClean))
ok('S1 web-contents-created 只作用于 webview 类型',
  /web-contents-created[\s\S]{0,200}getType\(\)\s*!==\s*'webview'/.test(mainClean))
// 2026-11-07：搜狗微信来宾要求「点文章不跳出软件」，站外导航改为应用内拦截 + 提示；
// QQ 工作台来宾仍转系统浏览器。旧断言写死 preventDefault 后 120 字内必须出现
// shell.openExternal，已随功能演进过期，这里改成按两条分支分别钉住真实行为。
ok('S1 非白名单导航 preventDefault，且 QQ 来宾仍交系统浏览器、搜狗来宾只提示',
  /will-navigate[\s\S]{0,300}qqGuard\.isUrlAllowed\(url\)[\s\S]{0,300}preventDefault\(\)[\s\S]{0,80}navigateOut\(contents, url\)/.test(mainClean) &&
  /function navigateOut[\s\S]{0,260}isWxGuest\(contents\)[\s\S]{0,160}notifyWx/.test(mainClean) &&
  /function navigateOut[\s\S]{0,400}shell\.openExternal\(url\)/.test(mainClean))
// 只取 wxPopup 函数体本身做否定断言，避免后面的 navigateOut 里出现
// shell.openExternal 被固定窗口误收进来（否定断言窗口不许写死字符数）。
const wxPopupBody = (function () {
  const i = mainClean.indexOf('function wxPopup')
  const j = i < 0 ? -1 : mainClean.indexOf('function navigateOut', i)
  return i >= 0 && j > i ? mainClean.slice(i, j) : ''
})()
ok('S1 搜狗弹窗白名单内回到同一 webview，不再 shell.openExternal',
  wxPopupBody.length > 200 &&
  /wxGuard\.isUrlAllowed\(url\)[\s\S]{0,300}contents\.loadURL\(url\)/.test(wxPopupBody) &&
  !/shell\.openExternal/.test(wxPopupBody))
ok('S1 弹窗白名单且新窗口最小权限',
  /setWindowOpenHandler[\s\S]{0,400}overrideBrowserWindowOptions[\s\S]{0,200}nodeIntegration:\s*false/.test(mainClean))
ok('S1 主进程不含任何 nodeIntegration:true', !/nodeIntegration:\s*true/.test(mainClean))
ok('S1 剪贴板通道做 sender 校验（fail-closed）',
  /qqplatform\/read-clipboard[\s\S]{0,200}event\.sender\s*!==\s*mainWindow\.webContents/.test(mainClean))
ok('S1 外链通道二次校验白名单',
  /qqplatform\/open-external[\s\S]{0,300}qqGuard\.isUrlAllowed/.test(mainClean))
ok('S1 地址栏通道复用同一份白名单且校验 sender',
  /qqplatform\/check-url[\s\S]{0,200}event\.sender\s*!==\s*mainWindow\.webContents[\s\S]{0,120}qqGuard\.isUrlAllowed\(url\)/.test(mainClean))
ok('S1 主进程不读 cookie / localStorage', !/document\.cookie|localStorage/.test(mainClean))

// S2 preload：只暴露两个用户主动触发的通道
ok('S2 preload 暴露 readClipboard', /readClipboard:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('qqplatform\/read-clipboard'\)/.test(preload))
ok('S2 preload 暴露 openExternal', /openExternal:\s*\(url\)\s*=>\s*ipcRenderer\.invoke\('qqplatform\/open-external',\s*url\)/.test(preload))
ok('S2 preload 暴露 checkUrl', /checkUrl:\s*\(url\)\s*=>\s*ipcRenderer\.invoke\('qqplatform\/check-url',\s*url\)/.test(preload))
// preload 顶部 require('electron') 是桥接所必需，判据要看「引入的能力」而不是禁止 require：
// 只允许 contextBridge/ipcRenderer，且不得把 fs / clipboard 写入 / cookie 暴露给渲染进程。
const preloadClean = stripComments(preload)
// 注意：IPC 通道名里天然含 'read-clipboard'，不能拿整个文件做 /clipboard/ 否定断言
const electronImport = (preloadClean.match(/const\s*\{([^}]*)\}\s*=\s*require\('electron'\)/) || [, ''])[1]
ok('S2 preload 只引入 contextBridge / ipcRenderer',
  /contextBridge/.test(electronImport) && /ipcRenderer/.test(electronImport) &&
  !/ipcMain|clipboard|BrowserWindow|shell\b|app\b/.test(electronImport) &&
  !/require\('fs'\)|require\('child_process'\)/.test(preloadClean))
ok('S2 preload 不写剪贴板 / 不读 cookie / 不开 Node 集成',
  !/clipboard\.write|document\.cookie|nodeIntegration:\s*true/.test(preloadClean))

// S3 白名单真跑（require 真模块，含反例注入）
const guard = require(rel('electron/qqplatform-guard.js'))
const allowUrls = [
  'https://q.qq.com/qqbot/dashboard/',
  'https://q.qq.com/',
  'https://bot.q.qq.com/wiki/develop/api-v2/',
  'https://xui.ptlogin2.qq.com/cgi-bin/xlogin',
  'https://connect.qq.com/widget/oauth'
]
const denyUrls = [
  'http://127.0.0.1:3000/api',
  'file:///C:/Windows/win.ini',
  'javascript:alert(1)',
  'data:text/html,<h1>x</h1>',
  'https://q.qq.com.evil.com/phish',
  'https://evil.com/q.qq.com',
  'https://notqq.com/',
  ''
]
ok('S3 白名单放行全部官方链路 (' + allowUrls.length + ' 条)',
  allowUrls.every((u) => guard.isUrlAllowed(u)), allowUrls.filter((u) => !guard.isUrlAllowed(u)).join(','))
ok('S3 反例注入全部拒绝 (' + denyUrls.length + ' 条)',
  denyUrls.every((u) => !guard.isUrlAllowed(u)), denyUrls.filter((u) => guard.isUrlAllowed(u)).join(','))
ok('S3 默认地址在白名单内', guard.isUrlAllowed(guard.DEFAULT_URL))

// S4 extractAppIds 真跑（从 TSX 提取函数体 → 去类型标注 → vm 执行）
const fnMatch = settings.match(/\nfunction extractAppIds\(text: string\): string\[\] \{([\s\S]*?)\n\}/)
ok('S4 提取到 extractAppIds 函数体（提取数 > 0）', !!fnMatch && fnMatch[1].length > 100,
  fnMatch ? '长度 ' + fnMatch[1].length : '未匹配')
let extract = null
if (fnMatch) {
  const body = fnMatch[1]
    .replace(/:\s*RegExpExecArray\s*\|\s*null/g, '')
    .replace(/:\s*string\[\]/g, '')
  try { extract = vm.runInNewContext('(function(text){' + body + '\n})', {}) } catch (e) {
    ok('S4 vm 真跑 extractAppIds', false, String(e))
  }
}
if (extract) {
  const cases = [
    ['AppID：1903408736', ['1903408736']],
    ['花卉小助手 102828913 在线', ['102828913']],
    ['1903408736, 102828913', ['1903408736', '102828913']],
    ['13800138000', []],                 // 反例：11 位手机号
    ['abc1234567890123def', []],         // 反例：13 位超长数字
    ['累计进群 7 累计用户 267', []]      // 反例：短数字不算 AppID
  ]
  let good = 0
  for (const [input, want] of cases) {
    let got = []
    try { got = extract(input) } catch (e) { got = ['THREW:' + e] }
    if (JSON.stringify(got) === JSON.stringify(want)) good++
    else console.log('     ↳ 用例不符：' + JSON.stringify(input) + ' 期望 ' + JSON.stringify(want) + ' 实得 ' + JSON.stringify(got))
  }
  ok('S4 extractAppIds 真跑 ' + cases.length + ' 条用例（含 3 条反例）', good === cases.length, good + '/' + cases.length)
}

// S5 设置页接线与合规边界
ok('S5 工作台默认折叠（不影响原有布局）', /qqp:\s*\{[\s\S]{0,120}open:\s*false/.test(setClean))
ok('S5 webview 手动创建（partition 生效的前提）', /document\.createElement\('webview'\)/.test(setClean))
const iPartition = setClean.indexOf("setAttribute('partition'")
const iSrc = setClean.indexOf("setAttribute('src'")
const iAppend = setClean.indexOf('host.appendChild(wv)')
ok('S5 partition / src 在 appendChild 之前设置',
  iPartition > 0 && iSrc > iPartition && iAppend > iSrc,
  'partition=' + iPartition + ' src=' + iSrc + ' append=' + iAppend)
ok('S5 登录态持久化 partition', /persist:qqopen/.test(setClean))
ok('S5 页面扫描只读 innerText', /executeJavaScript\('document && document\.body \? document\.body\.innerText : ""'\)/.test(setClean))
ok('S5 工作台代码不读 cookie / localStorage / 不发起 fetch',
  !/document\.cookie|localStorage|fetch\(/.test(setClean.slice(setClean.indexOf('qqpWebview()'), setClean.indexOf('async addBot()'))))
ok('S5 工作台不采集密码或自动写 appSecret',
  !/qqp[\s\S]{0,2000}type="password"|addForm\.appSecret'\s*:/.test(setClean))
ok('S5 回填只写 addForm.appId / nickname',
  /'addForm\.appId':\s*id/.test(setClean) && /patch\['addForm\.nickname'\]/.test(setClean))
ok('S5 地址栏/快捷入口统一走主进程白名单判权',
  /qqpGo\(url: string\)[\s\S]{0,700}api\.checkUrl\(u\)/.test(setClean) &&
  /qqpGoInput\(\)[\s\S]{0,120}qqpGo\(/.test(setClean) &&
  /qqpNav\(e: any\)[\s\S]{0,180}qqpGo\(url\)/.test(setClean))
ok('S5 渲染含可编辑地址栏', /className="qqp-addr"/.test(setClean))

// 渲染引用的 ctx.qqp* 方法必须真实存在（防止「点击没反应」）
const hooks = Array.from(new Set((setClean.match(/onClick=\{ctx\.(qqp[A-Za-z]+)\}/g) || [])
  .map((s) => s.replace('onClick={ctx.', '').replace('}', ''))))
ok('S5 提取到渲染 onClick 钩子数 > 0 (' + hooks.length + ')', hooks.length > 0)
// 方法可能是 async（qqpFromClipboard / qqpScan），判据要允许 async 前缀
const missing = hooks.filter((h) => !new RegExp('\\n  (?:async )?' + h + '\\(').test(setClean))
ok('S5 全部 onClick 钩子都有实例方法 (' + hooks.length + ' 项)', missing.length === 0, missing.join(','))

// S6 契约未被改动
ok('S6 mybot/add 仍要求 AppSecret 且真校验',
  /App ID 和 App Secret 必填/.test(serverSettings) && /qq\.verifyCredential\(appId,\s*appSecret\)/.test(serverSettings))
ok('S6 CSS 提供工作台样式', /\.qqp-frame/.test(css) && /\.qqp-cands/.test(css) && /\.qqp-fallback/.test(css) && /\.qqp-addr/.test(css))

console.log('=== S7 批量认领 / 状态快照（vm 真跑 + 静态） ===')
function fnBody(name) {
  const m = settings.match(new RegExp('\\nfunction ' + name + '\\([^)]*\\)\\s*:\\s*[^{]+\\{([\\s\\S]*?)\\n\\}'))
  return m ? m[1] : ''
}
function runFn(body, arg) {
  const box = { __arg: arg, __out: null }
  // 剥掉 TS 类型标注后放进 vm 真跑，不是用正则假装跑过
  // 先整块剥 `: any[]`（`any\[\]\b` 会失配，因为 ] 后不是词边界），再剥基础类型标注
  const plain = body
    .replace(/:\s*any\[\]\s*/g, '')
    .replace(/:\s*(?:string|number|boolean|any)\b/g, '')
  const js = '(function(text) {' + plain + '})(__arg)'
  vm.runInNewContext('__out = ' + js, box)
  return box.__out
}
const claimsBody = fnBody('parseClaimsCsv')
ok('S7 提取到 parseClaimsCsv 函数体（提取数 > 0）', claimsBody.length > 300, claimsBody.length)
if (claimsBody.length > 300) {
  const c1 = runFn(claimsBody, 'appId,appSecret,nickname\n1903408736,SECRET_A,花园助手\n1903407841，SECRET_B，养护工具，sandbox')
  ok('S7 正常行 + 全角逗号 + sandbox 解析',
    c1.length === 2 && c1[0].appId === '1903408736' && c1[0].appSecret === 'SECRET_A' &&
    c1[1].environment === 'sandbox' && c1[1].nickname === '养护工具', c1)
  const c2 = runFn(claimsBody, '# 注释行\nappId,appSecret\n123,SEC\n1903408736,\n')
  ok('S7 表头/注释跳过，非法 AppID 与空 Secret 标 invalid',
    c2.length === 2 && !!c2[0].invalid && !!c2[1].invalid, c2)
  const c3 = runFn(claimsBody, '13800138000,SECRET')
  ok('S7 11 位手机号不被当成 AppID（与 extractAppIds 同口径）', c3.length === 1 && !!c3[0].invalid, c3)
  const many = []
  for (let i = 0; i < 30; i++) many.push('19034087' + String(i).padStart(2, '0') + ',S' + i)
  const c4 = runFn(claimsBody, many.join('\n'))
  ok('S7 20 台上限（防误粘贴大文件）', c4.length === 20, c4.length)
}
const statsBody = fnBody('parsePlatformStats')
ok('S7 提取到 parsePlatformStats 函数体', statsBody.length > 100, statsBody.length)
if (statsBody.length > 100) {
  const s1 = runFn(statsBody, '机器人 A\n在线\n累计用户 1,267\n累计进群 38')
  ok('S7 快照提取在线 / 累计用户 / 累计进群',
    s1.online === '在线' && s1.users === '1267' && s1.groups === '38', s1)
  const s2 = runFn(statsBody, '暂无数据')
  ok('S7 无对应字段时留空（不猜、不补）', s2.users === '' && s2.groups === '' && s2.online === '', s2)
}
ok('S7 批量认领逐台走 mybot/add 并按 data.verified 判定',
  /callAuto\('mybot\/add'/.test(setClean) && /d\.verified/.test(setClean))
ok('S7 批量写库前显式确认且兼容 confirm 返回 undefined',
  /window\.confirm/.test(setClean) && /confirmed === false/.test(setClean))
ok('S7 执行完清空 batchText（Secret 不残留）', /'qqp\.batchText': ''/.test(setClean))
const tableIdx = setClean.indexOf('className="qqp-table"')
const tableSeg = tableIdx > 0 ? setClean.slice(tableIdx, tableIdx + 1200) : ''
ok('S7 结果表不回显 Secret', tableIdx > 0 && !/appSecret/.test(tableSeg) && /Secret 已隐藏/.test(tableSeg))
ok('S7 一键切换走 mybot/switch 并 reloadAll',
  /callAuto\('mybot\/switch', \{ appId \}/.test(setClean) && /this\.reloadAll\(\)/.test(setClean))
ok('S7 状态快照标注非官方数据源且不落自有后端',
  /非官方数据源/.test(setClean) && /不写入自有后端/.test(setClean))
ok('S7 批量认领默认折叠', /batchOpen:\s*false/.test(setClean))
ok('S7 CSS 提供批量认领与快照样式',
  /\.qqp-textarea/.test(css) && /\.qqp-table/.test(css) && /\.qqp-stats/.test(css))

console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
process.exit(fail ? 1 : 0)
