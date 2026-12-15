#!/usr/bin/env node
/**
 * 守卫：超级管理员白名单「只认账号 userId，绝不认设备 openid」（2026-10-20）
 * ───────────────────────────────────────────────────────────────
 * 背景（真实越权）：原 _isSuperAdmin(event, u) 用 `_openid(event)`（= cloud.getWXContext()
 * .OPENID，是「谁在操作小程序」的设备/微信身份）比对 SUPER_ADMIN_IDS 白名单。
 * 同一台手机/微信里切换任意 BOTbuddy 账号，openid 都不变 ⇒ 任何账号都被误判成平台管理员。
 * 实测：qqbot/捍卫周末（users 文档 isAdmin=false、role=''）登录后 admin/check 返回 isAdmin=true，
 * 能进后台管理，但用户列表开关是关的 —— 口径不一致 + 越权。
 *
 * 本守卫把「判权只看 u.userId」钉死：
 *   A. _isSuperAdmin 体内**不得**再出现 _openid(event)（否定断言 + 自证注入会抓到）；
 *   B. _isSuperAdmin 必须仍走 SUPER_ADMIN_IDS.indexOf(uid)，且 uid 取自 u.userId；
 *   C. user_list 返回生效 isAdmin（isAdmin || role==='admin' || 白名单）+ isWhitelistAdmin 标记；
 *   D. user_update 拒绝改动白名单管理员（防「开关关了但还能进」的假一致性）；
 *   E. 前端 switch 对白名单禁用 + 漏白名单时 JS 兜底拦截；wxml 显示「白名单」标记。
 *
 * 用法：node scripts/verify-admin-super-whitelist.js  → 退出码 0 即全绿
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const API = path.join(ROOT, 'cloudfunctions/qq-bot-api/index.js')
const MP = path.join(ROOT, 'miniprogram')
const WXML = path.join(MP, 'pages/admin/admin.wxml')
const WXSS = path.join(MP, 'pages/admin/admin.wxss')
const ADMIN_JS = path.join(MP, 'pages/admin/admin.js')

let fails = 0
const ok = (cond, msg) => { console.log((cond ? '  ✅ ' : '  ❌ ') + msg); if (!cond) fails++ }
const sec = (t) => console.log('\n' + t)

let src = fs.readFileSync(API, 'utf8')
if (src.charCodeAt(0) === 0xfeff) src = src.slice(1)
src = src.replace(/\r\n/g, '\n') // index.js 是 CRLF，归一化后再做跨行断言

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

sec('A. _isSuperAdmin 不得再认设备 openid')
// ⚠️ 本函数非 async（源码是 `function _isSuperAdmin`，不是 `async function`）。
// 正则若误写成 `async function` 会匹配不到 ⇒ saIdx=-1 ⇒ 整组假绿恒失败，故只匹配 `function`。
const saRe = /function _isSuperAdmin\s*\(/g
let m, saIdx = -1
while ((m = saRe.exec(src))) saIdx = m.index
ok(saIdx >= 0, '自证：定位到 _isSuperAdmin 函数体')
const saBody = saIdx >= 0 ? bodyOf(src, saIdx) : null
ok(!!saBody && saBody.length > 20, '自证：已取到 _isSuperAdmin 函数体（' + (saBody ? saBody.length : 0) + ' 字符）')
if (saBody) {
  const noComment = saBody.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
  // 🚨 核心否定断言：函数体内不得用 _openid(event) 判定白名单（这是本次越权的根因）
  ok(!/_openid\s*\(\s*event\s*\)/.test(noComment),
    'A1 🚫 _isSuperAdmin 体内不得出现 _openid(event)（openid 是设备身份，会误判平台管理员）')
  // 自证：把越权写法重新注入，A1 必须变红（证明否定断言不是恒绿）
  const injected = saBody.replace('const uid = (u && u.userId) || \'\'',
    'const openid = _openid(event) || \'\'\n  const uid = (u && u.userId) || \'\'')
  const injectedNoComment = injected.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
  ok(/_openid\s*\(\s*event\s*\)/.test(injectedNoComment),
    'A2 自证：注入 _openid(event) 后能被 A1 的探测器捕获（否定断言非恒绿）')
}

sec('B. _isSuperAdmin 仍走白名单（只认 userId）')
if (saBody) {
  ok(/SUPER_ADMIN_IDS\.indexOf\(uid\)\s*>=\s*0/.test(saBody), 'B1 仍用 SUPER_ADMIN_IDS.indexOf(uid) 判定')
  ok(/u\.userId/.test(saBody), 'B2 uid 取自 u.userId（账号身份，而非设备 openid）')
}

sec('C. user_list 返回生效管理员 + 白名单标记')
const ulIdx = src.indexOf('async function handleAdminUserList')
const ulBody = ulIdx >= 0 ? bodyOf(src, ulIdx) : null
ok(!!ulBody, '自证：已取到 handleAdminUserList 函数体')
if (ulBody) {
  ok(/isWhitelistAdmin\s*:\s*SUPER_ADMIN_IDS\.indexOf\(item\.userId\)\s*>=\s*0/.test(ulBody),
    'C1 返回 isWhitelistAdmin 标记（白名单 userId 命中）')
  ok(
    /isAdmin:\s*!!\s*\(\s*item\.isAdmin\s*\|\|\s*item\.role\s*===\s*'admin'\s*\|\|\s*SUPER_ADMIN_IDS\.indexOf\(item\.userId\)\s*>=\s*0\s*\)/
      .test(ulBody),
    'C2 isAdmin 取「isAdmin || role===\'admin\' || 白名单」三者并集（与 _isPlatformAdmin 同口径）')
}

sec('D. user_update 拒绝改动白名单管理员')
const uuIdx = src.indexOf('async function handleAdminUserUpdate')
const uuBody = uuIdx >= 0 ? bodyOf(src, uuIdx) : null
ok(!!uuBody, '自证：已取到 handleAdminUserUpdate 函数体')
if (uuBody) {
  ok(/SUPER_ADMIN_IDS\.indexOf\(targetUserId\)\s*>=\s*0/.test(uuBody) &&
      /白名单超级管理员/.test(uuBody),
    'D1 目标为白名单管理员时拒绝修改（防「开关关了却仍能进后台」的假一致性）')
}

sec('E. 前端：白名单管理员开关禁用 + 兜底拦截')
const wxml = fs.readFileSync(WXML, 'utf8')
const adminJs = fs.readFileSync(ADMIN_JS, 'utf8')
// WXML 属性带引号：disabled="{{...}}"，正则须含 "=" 后的双引号，否则匹配不到（曾误写成 disabled={{...}} 导致假红）
ok(/disabled="\{\{item\.isWhitelistAdmin\}\}"/.test(wxml),
  'E1 前端 switch 对白名单管理员 disabled（界面不可切换）')
ok(/class="whitelist-tag"[^>]*wx:if="\{\{item\.isWhitelistAdmin/.test(wxml),
  'E2 wxml 显示「白名单」标记（与列表口径一致）')
const tIdx = adminJs.indexOf('async toggleUserRole')
const tBody = tIdx >= 0 ? bodyOf(adminJs, tIdx) : null
ok(!!tBody, '自证：已取到 toggleUserRole 函数体')
if (tBody) {
  ok(/const whitelist\s*=\s*e\.currentTarget\.dataset\.whitelist/.test(tBody) &&
      /白名单管理员不可修改/.test(tBody) && /loadUsers\(\)/.test(tBody),
    'E3 toggleUserRole 读到 whitelist 标记并兜底拦截（即使开关被意外启用也拦）')
}
ok(/\.whitelist-tag\s*\{/.test(fs.readFileSync(WXSS, 'utf8')),
  'E4 admin.wxss 定义了 .whitelist-tag 样式（wxml↔wxss 双向锁）')

console.log('\n' + (fails === 0 ? '✅ verify-admin-super-whitelist：全部通过' : '❌ verify-admin-super-whitelist：' + fails + ' 项失败'))
process.exit(fails === 0 ? 0 : 1)
