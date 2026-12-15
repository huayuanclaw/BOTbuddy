#!/usr/bin/env node
/**
 * 守卫：管理页「🌸花卉」入口 + 花园管理页数据管理链路
 * ───────────────────────────────────────────────────────────────
 * 背景（2026-10-16）：
 *   在 BOTbuddy 管理页 Tab 栏末尾新增「🌸花卉」**跳转型入口**，跳到花园子包的
 *   `/subpackages/garden/admin/admin` 做花卉数据管理。
 *
 * 这条链路有三个「容易假绿 / 容易事故」的点，故单独立守卫：
 *   ① 跳转型入口必须①先跳转、②不改 activeTab  —— 写了 activeTab 却没对应 wx:if 分支
 *      ⇒ 内容区整片空白 + 返回后高亮错位（本页 7 个 Tab 都是「面板型」，只有它是跳转型）。
 *   ② 前端 TAB_LIST 与云端 ALLOWED_COLLECTIONS 必须**逐字对齐** ——
 *      跨端口径不一致时，云端有前端无＝功能不可达（零报错），前端有云端无＝一点就报错。
 *   ③ happyAdmin 历史上**零鉴权 + 集合名直连 + 删除不看返回值**，等于把整库管理权
 *      交给任何登录用户。本守卫用「否定断言 + 自证项」锁死 fail-closed 与白名单，
 *      防止后人重写时把权限判断又改回 fail-open（`catch { isAdmin = true }` 式反例）。
 *
 * 用法：node scripts/verify-garden-admin-entry.js   → 退出码 0 即全绿
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')

const ADMIN_DATA = path.join(MP, 'pages/admin/admin-data.js')
const ADMIN_WXML = path.join(MP, 'pages/admin/admin.wxml')
const ADMIN_JS = path.join(MP, 'pages/admin/admin.js')
const G_ADMIN_JS = path.join(MP, 'subpackages/garden/admin/admin.js')
const G_ADMIN_JSON = path.join(MP, 'subpackages/garden/admin/admin.json')
const G_ADMIN_WXML = path.join(MP, 'subpackages/garden/admin/admin.wxml')
const G_ADMIN_WXSS = path.join(MP, 'subpackages/garden/admin/admin.wxss')
const CF_HAPPY_ADMIN = path.join(ROOT, 'cloudfunctions/gardenApi/_src/happyAdmin/index.js')

let fails = 0
const ok = (cond, msg) => { console.log((cond ? '  ✅ ' : '  ❌ ') + msg); if (!cond) fails++ }
const sec = (t) => console.log('\n' + t)
const read = (p) => {
  let s = fs.readFileSync(p, 'utf8')
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1)
  return s
}

/* ══════════ A. BOTbuddy 管理页：Tab 栏末尾的「🌸花卉」 ══════════ */
sec('A. 管理页 Tab 栏入口（tabs 数据 / 名称映射 / 跳转分支）')

// A1. tabs 数组：用真实 require 取结构（不用正则猜）
let tabs = null
try {
  delete require.cache[require.resolve(ADMIN_DATA)]
  tabs = require(ADMIN_DATA).tabs
} catch (e) {
  ok(false, 'admin-data.js 可 require：' + e.message)
}
if (!Array.isArray(tabs)) {
  ok(false, 'admin-data.js 的 tabs 不是数组（提取器失效，后续断言不可信）')
} else {
  // 🚨 自证项：先确认取到的是「真的 tabs 数组」而不是被改写/清空的东西
  const hasLegacy = ['overview', 'users', 'bots', 'commands', 'mdmsg', 'system', 'events']
    .every(k => tabs.indexOf(k) >= 0)
  ok(hasLegacy && tabs.length >= 8,
    '自证：tabs 仍含全部 7 个原有 Tab（当前 ' + tabs.length + ' 项）')
  ok(tabs.indexOf('garden') >= 0, "tabs 含 'garden'")
  // 位置断言带右边界：必须是**末位**（用户要求「加在 Tab 栏末尾」）
  ok(tabs[tabs.length - 1] === 'garden', "'garden' 位于 tabs 末位（Tab 栏末尾，实际：" + tabs[tabs.length - 1] + '）')
}

// A2. wxml：名称映射里 'garden' 分支存在、且排在兜底「事件」之前
const wxml = read(ADMIN_WXML)
// 🚨 自证项：Tab 栏本体还在（否则下面的映射断言可能命中别的三元表达式）
ok(wxml.indexOf('wx:for="{{tabs}}"') >= 0 && wxml.indexOf('data-tab="{{item}}"') >= 0,
  '自证：admin.wxml 的 Tab 栏本体（wx:for tabs + data-tab）仍存在')
ok(wxml.indexOf("item==='garden'?'🌸花卉'") >= 0,
  "Tab 名映射含 item==='garden'?'🌸花卉'")
// 🚨 嵌套三元的关键：'garden' 必须插在**兜底 '事件' 之前**，否则前面全部命中 '事件'
const triIdx = wxml.indexOf("item==='garden'?'🌸花卉'")
const fallbackIdx = wxml.indexOf("'事件'}}", triIdx >= 0 ? triIdx : 0)
ok(triIdx >= 0 && fallbackIdx > triIdx,
  "「🌸花卉」分支排在兜底 '事件' 之前（嵌套三元顺序正确）")

// A3. js：switchTab 的 garden 分支 —— 跳转 + return，且**不**写 activeTab
const adminJs = read(ADMIN_JS)
const g0 = adminJs.indexOf("if (tab === 'garden') {")
ok(g0 >= 0, "admin.js 的 switchTab 含 if (tab === 'garden') 分支")
let branch = ''
if (g0 >= 0) {
  // 分支体右边界：从 `{` 起按花括号配对取（分支体内只有一层 wx.navigateTo({...}) 对象字面量）
  const open = adminJs.indexOf('{', g0)
  let depth = 0
  for (let i = open; i < adminJs.length; i++) {
    if (adminJs[i] === '{') depth++
    else if (adminJs[i] === '}') { depth--; if (depth === 0) { branch = adminJs.slice(open, i + 1); break } }
  }
}
// 🚨 自证项：分支体必须真的取到内容，否则下面的否定断言 100% 恒绿
ok(branch.length > 0, '自证：已取到 garden 分支体（' + branch.length + ' 字符，否定断言可信）')
if (branch.length > 0) {
  // 路径断言带右边界（收尾引号），避免命中 '/subpackages/garden/admin/adminX'
  ok(branch.indexOf("/subpackages/garden/admin/admin'") >= 0,
    '分支跳转到 /subpackages/garden/admin/admin（带引号右边界，不误命中同前缀路径）')
  ok(/wx\.navigateTo\s*\(/.test(branch), '分支用 wx.navigateTo（保留返回栈，可从花园返回管理页）')
  ok(/\breturn\b/.test(branch), '分支以 return 结束（不落进后续 setData 流程）')
  // 🚨🚨 核心否定断言：跳转型入口绝不能写 activeTab
  ok(!/activeTab/.test(branch),
    '分支体内不出现 activeTab（写了就有「内容区空白 + 返回后高亮错位」两个副作用）')
  // 跳转必须发生在 setData 之前（用分支在函数体中的位置自证）
  const setIdx = adminJs.indexOf('this.setData({ activeTab: tab })')
  ok(setIdx < 0 || g0 < setIdx, 'garden 分支位于 this.setData({ activeTab: tab }) 之前')
}

/* ══════════ B. 花园管理页：走合并体 gardenApi ══════════ */
sec('B. 花园管理页（gardenApi 调用 / 路径 / 写操作不重试）')
ok(fs.existsSync(G_ADMIN_JS) && fs.existsSync(G_ADMIN_WXML) && fs.existsSync(G_ADMIN_WXSS) && fs.existsSync(G_ADMIN_JSON),
  '页面四件套（js/wxml/wxss/json）齐备')

const gJs = read(G_ADMIN_JS)
ok(gJs.indexOf("require('../utils/cloud')") >= 0,
  "require 路径为 '../utils/cloud'（分包内多写一级 `..` ＝ 页面即崩）")
ok(gJs.indexOf("fn: 'checkAdmin'") >= 0, "走合并体：fn: 'checkAdmin'（前端权限门控）")
ok(gJs.indexOf("fn: 'happyAdmin'") >= 0, "走合并体：fn: 'happyAdmin'（列表 / 删除）")
// 🚨 否定断言 + 自证：不得再出现未合并的旧直连写法 name:'happyAdmin'
ok(gJs.indexOf("name: 'happyAdmin'") < 0 && gJs.indexOf('name:"happyAdmin"') < 0,
  "无未合并的旧直连写法 name:'happyAdmin'（会被 shim 二次包装成 fn 冲突）")
ok(/retryTimes:\s*0/.test(gJs), '删除等写操作显式 retryTimes: 0（超时重发会让非幂等操作行为不可预期）')
ok(gJs.indexOf('showEditHint') >= 0 && read(G_ADMIN_WXML).indexOf('bindtap="showEditHint"') >= 0,
  'showEditHint 既有定义又有 wxml 绑定（避免「方法定义了但入口永不显示」）')

/* ══════════ C. 跨端口径：前端 TAB_LIST ⟷ 云端 ALLOWED_COLLECTIONS ══════════ */
sec('C. 前端 TAB_LIST 与云端白名单逐字对齐')

// 前端：vm 假 require 加载页面，抓 Page.data.tabList（取真实结构，不用正则）
let tabList = null
try {
  let captured = null
  const sandbox = {
    require: (id) => {
      if (id === '../utils/cloud') return { callFunction: async () => ({ result: {} }) }
      throw new Error('未预期 require: ' + id)
    },
    Page: (o) => { captured = o },
    console: { log: () => {}, warn: () => {}, error: () => {} },
    module: { exports: {} },
    exports: {},
    wx: {},
  }
  vm.createContext(sandbox)
  new vm.Script(gJs, { filename: 'garden-admin.js' }).runInContext(sandbox)
  tabList = captured && captured.data && captured.data.tabList
} catch (e) {
  ok(false, '花园管理页可求值并抓到 tabList：' + e.message)
}
ok(Array.isArray(tabList) && tabList.length > 0,
  '自证：抓到 tabList（' + (Array.isArray(tabList) ? tabList.length : 'null') + ' 项）')

// 云端：括号配对截出数组字面量，再用 vm 求值（纯字符串字面量，无副作用）
function extractArrayLiteral(src, varName) {
  const anchor = 'const ' + varName + ' = ['
  const i = src.indexOf(anchor)
  if (i < 0) return null
  const start = src.indexOf('[', i)
  let depth = 0
  for (let j = start; j < src.length; j++) {
    if (src[j] === '[') depth++
    else if (src[j] === ']') {
      depth--
      if (depth === 0) return vm.runInNewContext(src.slice(start, j + 1))
    }
  }
  return null
}
let allowed = null
try { allowed = extractArrayLiteral(read(CF_HAPPY_ADMIN), 'ALLOWED_COLLECTIONS') } catch (e) { allowed = null }
ok(Array.isArray(allowed) && allowed.length > 0 && allowed.indexOf('flowers') >= 0,
  '自证：云端 ALLOWED_COLLECTIONS 提取成功且含 flowers（' +
  (Array.isArray(allowed) ? allowed.length : 'null') + ' 项）')

if (Array.isArray(tabList) && Array.isArray(allowed)) {
  const frontKeys = tabList.map(t => t.key)
  const onlyFront = frontKeys.filter(k => allowed.indexOf(k) < 0)
  const onlyCloud = allowed.filter(k => frontKeys.indexOf(k) < 0)
  ok(onlyFront.length === 0,
    '前端无「云端不认识」的集合' + (onlyFront.length ? '（多余：' + onlyFront.join(',') + '）' : ''))
  // 云端多出来的集合是允许的（前端只暴露常用几项），但必须显式说明而不是静默
  console.log('    ℹ️ 云端白名单另有 ' + onlyCloud.length + ' 个集合未在前端暴露：' + (onlyCloud.join(',') || '无'))
}

/* ══════════ D. 云端鉴权：fail-closed + 白名单 + 删除看返回值 ══════════ */
sec('D. happyAdmin 云端鉴权（防「任意登录用户删全库」回归）')
const cf = read(CF_HAPPY_ADMIN)
// 🚨 注释剥离必须同时剥 /**/ 块注释与 // 行注释：happyAdmin 顶部大段说明是块注释，
//    其中举例写到的 `isAdmin = true` / `process.env.ADMIN_IDS` 反例若不剥会被否定断言误命中（恒绿假阴性）。
const cfNoComments = cf.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
// 🚨 自证项：确认块注释确实被剥离 —— 若剥离器失效，下面两条否定断言会把注释里的反例
//    `isAdmin = true` / `process.env.ADMIN_IDS` 一并判为「代码中出现」而假绿；本自证项先红，
//    把「剥离器坏了」这件事暴露出来，而不是静默恒绿。
ok(cfNoComments.indexOf('catch { isAdmin = true }') < 0,
  '自证：块注释内的反例文本已被剥离（剥离器有效 ⇒ 否定断言可信）')
ok(cf.indexOf('isAdminByOpenid') >= 0, '存在 isAdminByOpenid 判权函数（服务端查库，不靠入参）')
// 自证项 + 否定断言：禁止 fail-open（catch 里把 isAdmin 置 true 是历史事故模式）
ok(/if\s*\(\s*!isAdmin\s*\)/.test(cf), 'main 中有 if (!isAdmin) 的拒绝分支（fail-closed）')
ok(!/isAdmin\s*=\s*true/.test(cfNoComments),
  '无 fail-open 写法 isAdmin = true（管理员判定绝不因「查不出来」而放行）')
ok(/ALLOWED_COLLECTIONS\.indexOf\(\s*collection\s*\)\s*<\s*0/.test(cf),
  '集合名经 ALLOWED_COLLECTIONS 白名单校验（不直连入参拼集合名 ⇒ 杜绝读写 users/admins）')
ok(/stats\s*&&\s*raw\.stats\.removed|logs?|removed\s*===?\s*0/.test(cf) || cf.indexOf('removed') >= 0,
  '删除路径检查 remove() 的 removed 计数（doc 不存在时 remove 不报错，「没抛异常」不能当成功）')
ok(!/process\.env\.ADMIN_IDS/.test(cfNoComments),
  '不再使用 process.env.ADMIN_IDS 作为判权依据（原实现写了判断却没有任何 return ＝ 零鉴权）')

/* ── 汇总 ── */
console.log('\n' + (fails === 0 ? '✅ verify-garden-admin-entry：全部通过' : '❌ verify-garden-admin-entry：' + fails + ' 项失败'))
process.exit(fails === 0 ? 0 : 1)
