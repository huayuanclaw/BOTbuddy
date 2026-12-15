#!/usr/bin/env node
/**
 * verify-huahua-account.js — 花园子包「账号隔离 / 账号信息同源」守卫（2026-10-20）
 *
 * 背景（主人报障）：
 *   「huahua/pages/index/index.js 是不是没有做帐号的隔离？huahua/pages/profile/profile.js 的
 *     账号信息应该是按照 pages/profile/profile.js 的。」
 *
 * 实证根因（两条，互相独立）：
 *   ① 身份解析不一致 —— 首页 loadUserPlants 裸读 `wx.getStorageSync('openid')`（+ globalData 兜底），
 *      而 myGarden/addPlant 早已统一走 ensureRealOpenid()。storage 里若残留 temp_/test_/fix_
 *      假 openid，首页就按“假身份”查库 ⇒ 渲染出历史漂移身份的孤儿数据，观感就是“账号没隔离”。
 *      云端 my_garden 现存 5 条 `openid=temp_1775xxx`（_openid 却是真身）即为此形态。
 *   ② 账号两套体系 —— 主包账号 = session_token + user_info（下划线，pages/login 写入）；
 *      huahua = openid + userInfo（驼峰，旧花友体系）。两套互不感知 ⇒ 同一用户在花园 profile
 *      与主包 profile 看到两个昵称/两套头像，退出主账号后花园仍显示已登录。
 *
 * 本守卫锁定：
 *   A. utils/botAccount.js 本体（唯一真源读取器；只读不写；键位与 pages/login 一致）
 *   B. index.js：归属身份走 ensureRealOpenid；账号信息优先主账号
 *   C. profile.js：账号卡读主账号；退出联动清主账号；不再污染 app.globalData.userInfo
 *   D. profile.wxml/wxss：账号卡结构与样式双向锁
 *   E. 自证：ensureRealOpenid 工具仍在册（不许为了“统一”把真身份工具删掉）
 */
'use strict'

const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const MINI = path.join(ROOT, 'miniprogram')
const HUA = 'miniprogram/subpackages/huahua'
const F = {
  bot: HUA + '/utils/botAccount.js',
  ensure: HUA + '/utils/ensureRealOpenid.js',
  login: 'miniprogram/pages/login/login.js',
  idxJs: HUA + '/pages/index/index.js',
  idxWxml: HUA + '/pages/index/index.wxml',
  proJs: HUA + '/pages/profile/profile.js',
  proWxml: HUA + '/pages/profile/profile.wxml',
  proWxss: HUA + '/pages/profile/profile.wxss'
}

let pass = 0, fail = 0
function ok(name, cond, hint) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (hint ? '  — ' + hint : '')) }
}
function read(p) {
  const abs = path.join(ROOT, p)
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : ''
}
// 去行注释（否定断言必须先剔注释，否则注释里“引用旧写法”会假红）
function stripLineComments(s) {
  return s.split(/\r\n|\n/).map(l => l.replace(/^\s*\/\/.*$/, '')).join('\n')
}
// 提取方法体（大括号配平）。找不到返回 null —— 调用方必须单独断言“函数存在”，
// 否则 null 会让后续 includes 全部假绿（本项目守卫铁律）。
function fnBody(src, name) {
  const re = new RegExp('(?:^|[\\s;}])(?:async\\s+)?' + name + '\\s*\\([^)]*\\)\\s*\\{')
  const m = re.exec(src)
  if (!m) return null
  const start = src.indexOf('{', m.index + m[0].length - 1)
  let depth = 0
  for (let i = start; i < src.length; i++) {
    const c = src[i]
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return src.slice(start + 1, i)
    }
  }
  return null
}

console.log('\n=== A. utils/botAccount.js（主账号唯一真源读取器）===')

const botSrc = read(F.bot)
ok('A1 botAccount.js 存在', !!botSrc, '文件缺失')
ok('A2 导出 getBotAccount / isBotLoggedIn / goBotLogin / clearBotAccount',
  /module\.exports\s*=\s*\{[\s\S]*getBotAccount[\s\S]*isBotLoggedIn[\s\S]*goBotLogin[\s\S]*clearBotAccount[\s\S]*\}/.test(botSrc))
ok('A3 键位常量与主包一致（session_token / user_info）',
  /TOKEN_KEY\s*=\s*'session_token'/.test(botSrc) && /INFO_KEY\s*=\s*'user_info'/.test(botSrc))

// A4 与 pages/login 同源：键名必须真的在登录成功处写入
const loginSrc = read(F.login)
ok('A4 pages/login 真在写 session_token + user_info（真源存在，不是自说自话）',
  /setStorageSync\('session_token'/.test(loginSrc) && /setStorageSync\('user_info'/.test(loginSrc))

// A5 只读不写：本工具不得往主账号键里写（避免造出“半个登录态”）
const botStripped = stripLineComments(botSrc)
ok('A5 botAccount.js 不写主账号存储（只读）', !/wx\.setStorageSync/.test(botStripped))
ok('A5b 自证：确实读到了足够多行（防正则写错恒绿）',
  botStripped.split('\n').length > 40 && (botSrc.match(/removeStorageSync/g) || []).length >= 4,
  '剔注释后行数过少或 removeStorageSync 不足 4 处')

// A6 vm 真跑 getBotAccount 的六种情形
const cases = [
  { name: 'token+info → 已登录', store: { session_token: 'tk', user_info: { username: 'u1', nickname: '昵称A', avatar: 'cloud://a.jpg', loginType: 'wechat' } }, expect: v => v && v.displayName === '昵称A' && v.loginTypeLabel === '微信' && v.avatar === 'cloud://a.jpg' },
  { name: '无 token → null', store: { user_info: { username: 'u1' } }, expect: v => v === null },
  { name: '有 token 无 info → null（与主包“未登录”口径一致）', store: { session_token: 'tk' }, expect: v => v === null },
  { name: 'nickname 缺省 → 回退 username', store: { session_token: 'tk', user_info: { username: 'onlyuser' } }, expect: v => v && v.displayName === 'onlyuser' },
  { name: 'loginType=qq → QQ', store: { session_token: 'tk', user_info: { username: 'q', loginType: 'qq' } }, expect: v => v && v.loginTypeLabel === 'QQ' },
  { name: 'loginType 缺省 → 密码', store: { session_token: 'tk', user_info: { username: 'p' } }, expect: v => v && v.loginTypeLabel === '密码' }
]
const vmResults = []
for (const c of cases) {
  const sandbox = {
    module: { exports: {} },
    console,
    wx: {
      getStorageSync: k => (Object.prototype.hasOwnProperty.call(c.store, k) ? c.store[k] : ''),
      removeStorageSync: () => {},
      navigateTo: () => {},
      reLaunch: () => {}
    },
    getApp: () => ({ globalData: {} })
  }
  let res = 'THROW'
  try {
    vm.runInNewContext(botSrc, sandbox, { timeout: 3000 })
    res = sandbox.module.exports.getBotAccount()
  } catch (e) {
    res = 'THROW:' + e.message
  }
  vmResults.push(JSON.stringify(res))
  ok('A6 vm ' + c.name, c.expect(res), '实际: ' + JSON.stringify(res))
}
ok('A6b 自证：六种情形并非同一结果（vm 真跑有效）',
  new Set(vmResults).size >= 4, '结果多样性不足: ' + new Set(vmResults).size)

// A7 clearBotAccount 清的键必须覆盖主包退出登录的全部键位
const clearBody = fnBody(botSrc, 'clearBotAccount')
ok('A7 clearBotAccount 存在且可提取', !!clearBody)
ok('A8 clearBotAccount 清 TOKEN_KEY / INFO_KEY / _loginAt',
  !!clearBody && /removeStorageSync\(TOKEN_KEY\)/.test(clearBody) && /removeStorageSync\(INFO_KEY\)/.test(clearBody) && /_loginAt/.test(clearBody))
ok('A9 clearBotAccount 复位 globalData.isLoggedIn / userInfo',
  !!clearBody && /isLoggedIn\s*=\s*false/.test(clearBody) && /globalData\.userInfo\s*=\s*null/.test(clearBody))

console.log('\n=== B. 首页 index.js（归属身份 + 账号信息）===')

const idxSrc = read(F.idxJs)
const idxStripped = stripLineComments(idxSrc)
ok('B1 require ensureRealOpenid（解构）', /const\s*\{\s*ensureRealOpenid\s*\}\s*=\s*require\(['"]\.\.\/\.\.\/utils\/ensureRealOpenid['"]\)/.test(idxSrc))
ok('B2 require botAccount', /const\s+botAccount\s*=\s*require\(['"]\.\.\/\.\.\/utils\/botAccount['"]\)/.test(idxSrc))

const loadPlants = fnBody(idxSrc, 'loadUserPlants')
ok('B3 loadUserPlants 可提取（函数存在）', !!loadPlants)
ok('B4 归属身份走 ensureRealOpenid()', !!loadPlants && /const\s+openid\s*=\s*await\s+ensureRealOpenid\(\)/.test(loadPlants))
ok('B5 拿不到身份时显示空态并 return（绝不用假身份查库）',
  !!loadPlants && /if\s*\(!openid\)\s*\{[\s\S]*?myPlants:\s*\[\][\s\S]*?return/.test(loadPlants))
ok('B6 查询条件仍是 openid 字段（数据归属没被改错字段）',
  !!loadPlants && /\.where\(\{\s*openid:\s*openid\s*\}\)/.test(loadPlants))

// B7 否定断言：loadUserPlants 内不得再裸读 storage openid / globalData.openid 兜底
const plantsStripped = stripLineComments(loadPlants || '')
const bareReadRe = /getStorageSync\(\s*['"]openid['"]\s*\)/
const globalOpenidRe = /globalData\.openid/
ok('B7 loadUserPlants 不再裸读 storage openid', !bareReadRe.test(plantsStripped))
ok('B7b loadUserPlants 不再用 globalData.openid 兜底身份', !globalOpenidRe.test(plantsStripped))
// 自证：把旧写法合成一份“旧代码”，检测器必须能抓住（否则两个否定断言恒绿）
const oldSnippet = "let openid = wx.getStorageSync('openid');\nif (!openid && app.globalData.openid) { openid = app.globalData.openid; }"
ok('B7c 自证：旧写法合成串会被检测器抓住', bareReadRe.test(oldSnippet) && globalOpenidRe.test(oldSnippet))
ok('B7d 自证：被扫的真实函数体足够长', plantsStripped.split('\n').length > 15,
  '行数: ' + plantsStripped.split('\n').length)

const loadUserInfo = fnBody(idxSrc, 'loadUserInfo')
ok('B8 loadUserInfo 可提取', !!loadUserInfo)
const iBot = loadUserInfo ? loadUserInfo.indexOf('botAccount.getBotAccount()') : -1
const iLegacy = loadUserInfo ? loadUserInfo.indexOf("getStorageSync('userInfo')") : -1
ok('B9 账号信息优先主账号（getBotAccount 位于旧 userInfo 之前）',
  iBot >= 0 && (iLegacy < 0 || iBot < iLegacy), 'iBot=' + iBot + ' iLegacy=' + iLegacy)
ok('B10 未登录主账号时仍有展示兜底（花友小助手）',
  !!loadUserInfo && /花友小助手/.test(loadUserInfo))
ok('B11 首页 wxml 仍绑定 userInfo.nickname（数据契约未断）',
  /\{\{\s*userInfo\.nickname\s*\}\}/.test(read(F.idxWxml)))

console.log('\n=== C. 花园 profile.js（账号卡 / 退出联动 / 不污染主账号）===')

const proSrc = read(F.proJs)
const proStripped = stripLineComments(proSrc)
ok('C1 require botAccount', /const\s+botAccount\s*=\s*require\(['"]\.\.\/\.\.\/utils\/botAccount['"]\)/.test(proSrc))
ok('C2 data 声明 botAccount / botLoggedIn',
  /botAccount:\s*null/.test(proSrc) && /botLoggedIn:\s*false/.test(proSrc))

const onLoad = fnBody(proSrc, 'onLoad') || ''
const onShow = fnBody(proSrc, 'onShow') || ''
const loadAcc = fnBody(proSrc, 'loadBotAccount') || ''
const quickLogin = fnBody(proSrc, 'quickLogin') || ''
const logout = fnBody(proSrc, 'handleLogout') || ''

ok('C3 onLoad / onShow / loadBotAccount / quickLogin / handleLogout 均可提取',
  !!onLoad && !!onShow && !!loadAcc && !!quickLogin && !!logout)
ok('C4 onLoad 在 pageLoading:false 之前同步账号卡（避免闪现旧昵称）',
  onLoad.indexOf('this.loadBotAccount()') >= 0 && onLoad.indexOf('this.loadBotAccount()') < onLoad.indexOf('pageLoading: false'))
ok('C5 onShow 重读账号（从主登录页返回/切号后更新）', /this\.loadBotAccount\(\)/.test(onShow))
ok('C6 loadBotAccount 走 botAccount.getBotAccount()', /botAccount\.getBotAccount\(\)/.test(loadAcc))
ok('C7 已登录分支写 botLoggedIn:true 且合并昵称/头像',
  /botLoggedIn:\s*true/.test(loadAcc) && /nickName:\s*acc\.displayName/.test(loadAcc) && /avatarUrl:\s*acc\.avatar/.test(loadAcc))
ok('C8 未登录分支 botLoggedIn:false 且保留旧展示兜底',
  /botLoggedIn:\s*false/.test(loadAcc) && /getStorageSync\('userInfo'\)/.test(loadAcc))
ok('C9 quickLogin 委托主账号登录（不再自建第二套身份）',
  /botAccount\.goBotLogin\(\)/.test(quickLogin) && !/name:\s*'login'/.test(quickLogin))
ok('C9b 自证：旧写法（cloud login 建身份）会被 C9 检测器抓住',
  /name:\s*'login'/.test("await wx.cloud.callFunction({ name: 'login' })"))
ok('C10 handleLogout 联动清主账号', /botAccount\.clearBotAccount\(\)/.test(logout))

// C11 否定断言：不得再往 app.globalData.userInfo 写旧花友对象（账号污染点）
const pollutionRe = /app\.globalData\.userInfo\s*=(?!=)/
ok('C11 不再污染 app.globalData.userInfo（账号内存副本）', !pollutionRe.test(proStripped))
ok('C11b 自证：旧的污染写法会被检测器抓住',
  pollutionRe.test('app.globalData.userInfo = loginStatus.userInfo'))
ok('C11c 自证：剔注释后仍有足够多代码行',
  proStripped.split('\n').length > 300, '行数: ' + proStripped.split('\n').length)

// C12 不再保留第二套“刷新用户信息”路径
ok('C12 旧 refreshUserInfo 双路径已删（账号刷新只走 loadBotAccount）',
  !/refreshUserInfo\s*\(/.test(proStripped))
ok('C13 goBotLogin / goBotProfile 入口在册',
  /goBotLogin\s*\(\s*\)\s*\{/.test(proSrc) && /goBotProfile\s*\(\s*\)\s*\{/.test(proSrc) && /\/pages\/profile\/profile/.test(proSrc))

console.log('\n=== D. profile.wxml / wxss（账号卡结构与样式双向锁）===')

const proWxml = read(F.proWxml)
const proWxss = read(F.proWxss)
ok('D1 wxml 存在账号卡区块 .bot-account-bar', /class="bot-account-bar"/.test(proWxml))
ok('D2 账号卡含已登录/未登录两分支',
  /wx:if="\{\{botLoggedIn\}\}"/.test(proWxml) && /<block wx:else>/.test(proWxml))
ok('D3 未登录 → 去登录 / 已登录 → 账号详情，两个绑定都在',
  /bindtap="goBotLogin"/.test(proWxml) && /bindtap="goBotProfile"/.test(proWxml))
ok('D4 账号卡展示主账号昵称/用户名（数据契约）',
  /\{\{\s*botAccount\.nickname \|\| botAccount\.username\s*\}\}/.test(proWxml) && /用户名：\{\{\s*botAccount\.username\s*\}\}/.test(proWxml))
ok('D5 账号卡标题写明 BOTbuddy 账号（与花园自有身份区分）', /BOTbuddy 账号/.test(proWxml))

// D6 双向锁：wxml 用到的 bot-account-* 类必须都在 wxss 真定义
const used = new Set((proWxml.match(/bot-account-[a-z-]+/g) || []))
const missing = [...used].filter(c => !new RegExp('\\.' + c + '\\s*\\{').test(proWxss))
ok('D6 wxml 用到的每个 bot-account-* 类都在 wxss 定义',
  missing.length === 0, '缺定义: ' + missing.join(', '))
ok('D7 自证：确实收集到足够多的类（防正则写错导致 D6 恒绿）',
  used.size >= 7, '收集到 ' + used.size + ' 个')
ok('D8 hover-class 类也真在 wxss 定义（.bot-account-action-hover）',
  /hover-class="bot-account-action-hover"/.test(proWxml) && /\.bot-account-action-hover\s*\{/.test(proWxss))

console.log('\n=== E. 伴随约束（真身份工具在册 / 不误伤）===')

const ensureSrc = read(F.ensure)
ok('E1 ensureRealOpenid 工具仍在（不得为“统一账号”删掉真身份入口）',
  /ensureRealOpenid/.test(ensureSrc) && /module\.exports/.test(ensureSrc))
ok('E2 假 openid 前缀黑名单三档在册',
  ['temp_', 'test_', 'fix_'].every(p => ensureSrc.includes("'" + p + "'")))
ok('E3 botAccount 不把驼峰 userInfo 当账号（防回退到旧体系）',
  !/getStorageSync\(['"]userInfo['"]\)/.test(stripLineComments(botSrc)))

if (fail > 0) {
  console.error(`\n❌ verify-huahua-account 失败：${fail} 项 / 共 ${pass + fail} 项`)
  process.exit(1)
}
console.log(`\n✅ verify-huahua-account 通过（${pass} 项全绿：账号真源同源 + 身份唯一入口 + 账号卡双向锁）`)
process.exit(0)
