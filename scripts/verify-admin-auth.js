#!/usr/bin/env node
/**
 * 守卫：后台管理鉴权统一（2026-10-16）
 * ───────────────────────────────────────────────────────────────
 * 背景（真实事故）：
 *   「设置页 → 进入后台管理」点击后进不去。根因是 `admin/check` 只查 users 文档的
 *   role/isAdmin，**漏掉了 SUPER_ADMIN_IDS 白名单** ⇒ 白名单账号（主人）被判定为
 *   「无权限」，admin 页 onLoad 直接 navigateBack。同族还有两个更严重的坑：
 *     · `handleAdminStats/GroupList/SystemStatus/RecentEvents` **零管理员校验**，
 *       任意登录用户可读全站统计 / 人群列表 / 事件；
 *     · `admin/promote` **零鉴权**，任意登录用户能把自己提升为超级管理员。
 *
 * 本守卫把「管理员判定只有一条路」钉死，防止后人重写时又各写各的口径：
 *   A. 定义唯一的 `_isPlatformAdmin`；且其函数体真的被取到（自证项）。
 *   B. 该助手必须认 `_isSuperAdmin`（白名单）＋ users 文档 role/isAdmin，且 fail-closed。
 *   C. 每个 `handleAdmin*` 都必须调用它，且守卫在「成功返回」之前（非死代码）。
 *   D. 旧的漏白名单写法 `adm.role !== 'admin'` 已被清除（否定断言）。
 *
 * 用法：node scripts/verify-admin-auth.js   → 退出码 0 即全绿
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const API = path.join(ROOT, 'cloudfunctions/qq-bot-api/index.js')
const MP = path.join(ROOT, 'miniprogram')

let fails = 0
const ok = (cond, msg) => { console.log((cond ? '  ✅ ' : '  ❌ ') + msg); if (!cond) fails++ }
const sec = (t) => console.log('\n' + t)

let src = fs.readFileSync(API, 'utf8')
if (src.charCodeAt(0) === 0xfeff) src = src.slice(1)
// index.js 是 CRLF（git ls-files --eol = i/crlf w/crlf）⇒ 归一化后再做跨行断言
src = src.replace(/\r\n/g, '\n')

/** 从某个「函数起始下标」按花括号配对截出函数体（含首尾大括号） */
function bodyOf(source, startIdx) {
  const open = source.indexOf('{', startIdx)
  if (open < 0) return null
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}') { depth--; if (depth === 0) return source.slice(open, i + 1) }
  }
  return null
}

/* ══════════ A. 唯一助手 _isPlatformAdmin ══════════ */
sec('A. 统一判权助手 _isPlatformAdmin')
const defRe = /async function _isPlatformAdmin\s*\(/g
const defs = []
let m
while ((m = defRe.exec(src))) defs.push(m.index)
ok(defs.length === 1, '定义了唯一的 _isPlatformAdmin（实际 ' + defs.length + ' 个）')
const helperBody = defs.length === 1 ? bodyOf(src, defs[0]) : null
// 🚨 自证项：函数体必须真的取到，否则 B 段否定断言会静默恒绿
ok(!!helperBody && helperBody.length > 100,
  '自证：已取到 _isPlatformAdmin 函数体（' + (helperBody ? helperBody.length : 0) + ' 字符）')

/* ══════════ B. 认白名单 + fail-closed ══════════ */
sec('B. 助手认 SUPER_ADMIN_IDS 白名单且 fail-closed')
if (helperBody) {
  // 🚨 本次事故的根因：少了这一条 —— 白名单账号被判无权限
  ok(/_isSuperAdmin\s*\(/.test(helperBody),
    '助手体内调用 _isSuperAdmin（认 SUPER_ADMIN_IDS 白名单，这是本次「进不去」的修复点）')
  ok(/role\s*===\s*'admin'/.test(helperBody) && /isAdmin\s*===\s*true/.test(helperBody),
    '助手体同时认 users 文档 role/isAdmin（旧口径保留）')
  ok(/catch\s*\(/.test(helperBody) && /return\s+false/.test(helperBody),
    'catch 分支返回 false（fail-closed：查不出来 ≠ 放行）')
  const noComment = helperBody.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
  ok(!/isAdmin\s*=\s*true/.test(noComment),
    '无 fail-open 写法 isAdmin = true（管理员判定绝不因异常而放行）')
}

/* ══════════ C. 每个 handleAdmin* 都走统一判定 ══════════ */
sec('C. 每个 handleAdmin* 都有统一判权守卫')
const hRe = /async function (handleAdmin\w+)\s*\(/g
const handlers = []
while ((m = hRe.exec(src))) handlers.push({ name: m[1], idx: m.index })
// 🚨 自证项：提取器须能识别到全部 handler，否则 C/D 段断言不可信
ok(handlers.length >= 11, '自证：识别到 ' + handlers.length + ' 个 handleAdmin* handler（≥11）')

const missing = []
const deadCode = []
for (const h of handlers) {
  const b = bodyOf(src, h.idx) || ''
  const gi = b.indexOf('_isPlatformAdmin(event, u)')
  if (gi < 0) { missing.push(h.name); continue }
  // 守卫必须在「成功返回」之前，否则形同虚设
  const oi = b.indexOf('return ok(')
  if (oi >= 0 && gi > oi) deadCode.push(h.name)
}
ok(missing.length === 0,
  '每个 handleAdmin* 都调用 _isPlatformAdmin' + (missing.length ? '（缺失：' + missing.join(',') + '）' : ''))
ok(deadCode.length === 0,
  '判权守卫均在成功返回之前（非死代码）' + (deadCode.length ? '（落后于 return ok：' + deadCode.join(',') + '）' : ''))

/* ══════════ D. 旧写法已清除 ══════════ */
sec('D. 旧的「漏白名单」判权写法已清除')
// 自证项：先确认全仓根本没有 adm.* 变量残留（若提取/归一化异常，这一步先红）
const admRefs = (src.match(/\badm\.role\b/g) || []).length
ok(admRefs === 0, '自证：全仓无 adm.role 引用（' + admRefs + ' 处）⇒ 否定断言可信')
ok(src.indexOf("adm.role !== 'admin'") < 0,
  "无残留旧写法 adm.role !== 'admin'（该写法漏 SUPER_ADMIN_IDS，是本次事故根因）")

/* ══════════ E. admin/check 的返回口径 ══════════ */
sec('E. admin/check 的返回口径')
const chkIdx = src.indexOf('async function handleAdminCheck')
const chkBody = chkIdx >= 0 ? bodyOf(src, chkIdx) : null
ok(!!chkBody && chkBody.length > 0, '自证：已取到 handleAdminCheck 函数体')
if (chkBody) {
  ok(/const isAdmin = await _isPlatformAdmin\(event, u\)/.test(chkBody),
    'handleAdminCheck 的 isAdmin 由 _isPlatformAdmin 计算')
  ok(chkBody.indexOf("user.role === 'admin'") < 0,
    'handleAdminCheck 内无内联 user.role 判定（避免与统一助手形成两套口径）')
  // 返回体用对象简写 { isAdmin, userId: u.userId, ... } ⇒ 断言键名存在而非 isAdmin: isAdmin
  ok(/\bisAdmin\b/.test(chkBody) && /userId\s*:\s*u\.userId/.test(chkBody),
    '返回体含 isAdmin 与 userId（前端据此决定是否放行跳转）')
}

/* ══════════ F. admin/promote 不再是零鉴权 ══════════ */
sec('F. admin/promote 不再是零鉴权')
const pmIdx = src.indexOf('async function handleAdminPromote')
const pmBody = pmIdx >= 0 ? bodyOf(src, pmIdx) : null
ok(!!pmBody && pmBody.length > 0, '自证：已取到 handleAdminPromote 函数体')
if (pmBody) {
  ok(pmBody.indexOf('_isPlatformAdmin(event, u)') >= 0,
    'admin/promote 有管理员守卫（原为任意登录用户可自我提权）')
}

/* ══════════ G. 前端「进入后台管理」链路（设置页） ══════════ */
sec('G. settings 前端「进入后台管理」链路')
const stPath = path.join(MP, 'pages/settings/settings.js')
const st = fs.readFileSync(stPath, 'utf8').replace(/\r\n/g, '\n')
const cIdx = st.indexOf('async checkAdminPermission')
const gIdx = st.indexOf('async goAdminPortal')
ok(cIdx >= 0 && gIdx >= 0, '自证：settings.js 同时存在 checkAdminPermission 与 goAdminPortal')
const cBody = cIdx >= 0 ? bodyOf(st, cIdx) : null
const gBody = gIdx >= 0 ? bodyOf(st, gIdx) : null
ok(!!cBody && cBody.length > 0, '自证：已取到 checkAdminPermission 函数体')
ok(!!gBody && gBody.length > 0, '自证：已取到 goAdminPortal 函数体')

if (cBody) {
  ok(/return\s+isAdmin/.test(cBody) && /return\s+false/.test(cBody),
    'checkAdminPermission 把判定结果 return 出来（成功/失败两分支都有返回值）')
}
if (gBody) {
  // 🚨 核心：跳转判定必须用返回值，不能在 await + setData 之后回读 this.data
  //    —— setData 异步合并，同批读回的可能是旧值，表现为「点了进不去后台」。
  const anchor = 'await this.checkAdminPermission()'
  const ai = gBody.indexOf(anchor)
  ok(ai >= 0, '自证：goAdminPortal 内含 ' + anchor + ' 锚点（否则下面的否定断言恒绿）')
  const after = ai >= 0 ? gBody.slice(ai) : ''
  ok(/const\s+isAdmin\s*=\s*await\s+this\.checkAdminPermission\(\)/.test(gBody),
    'goAdminPortal 用 checkAdminPermission 的返回值判定')
  ok(after.indexOf('this.data.adminPortal.isAdmin') < 0,
    'await checkAdminPermission() 之后不再回读 this.data.adminPortal.isAdmin（避开 setData 旧值陷阱）')
  ok(/navigateTo\(\{[\s\S]*?fail\s*:/.test(gBody),
    'goAdminPortal 的 navigateTo 带 fail 回调（打开失败不静默）')
}

/* ── 汇总 ── */
console.log('\n' + (fails === 0 ? '✅ verify-admin-auth：全部通过' : '❌ verify-admin-auth：' + fails + ' 项失败'))
process.exit(fails === 0 ? 0 : 1)
