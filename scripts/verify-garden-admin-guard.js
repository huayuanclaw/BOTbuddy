#!/usr/bin/env node
/**
 * verify-garden-admin-guard.js — gardenApi 管理员判定收敛守卫（2026-10-18）
 *
 * 事故背景：huahua profile「系统管理」入口不显示、推客管理接口 403。
 *   根因 = gardenApi 内 4 处管理员判定各写各的，全部漏 SUPER_ADMIN_IDS 白名单
 *   （qq-bot-api 2026-10-16 已收敛为 _isPlatformAdmin，huahua 侧复演同一个坑）：
 *     ① _src/checkAdmin/index.js（页面入口判定）
 *     ② _src/distributor/index.js 本地 checkAdmin()（只查 admins 空集合 ⇒ 全 403）
 *     ③ _src/baiduConfigManager/index.js 本地 checkAdminStatus()
 *     ④ _src/setUserAdmin/index.js 内联判定
 *   修复 = 抽 _src/_adminGuard.js 共享 isPlatformAdmin，四处全部收敛。
 *
 * 锁死内容：
 *   A. _adminGuard.js 存在，含 isPlatformAdmin 导出 + SUPER_ADMIN_IDS 白名单两值
 *      （与 qq-bot-api/index.js 同源；任一手改漂移即红）
 *   B. 四个判定点文件都必须 require('../_adminGuard')（防回退各写各的）
 *   C. 四个文件内不得再出现「绕过守卫的自建判定」：
 *      - 不得有 `collection('admins').where({ openid` 裸查（distributor 旧实现特征）
 *      - 不得有 `isAdmin: true` 拼进 users.where 的裸查（旧实现特征）
 *      - checkAdmin handler 不得保留旧的「方式1/2/3」注释结构（防 _build.py 覆盖回潮未清理）
 *   D. qq-bot-api/index.js 的 SUPER_ADMIN_IDS 两值必须在场（同源对端，防单侧漂移）
 *
 * 自证项：
 *   S1. 必须找到全部 4 个判定点文件（路径失效即红）
 *   S2. 反例注入：把 checkAdmin/index.js 的 require 行删掉写临时副本，必须报红
 *       （恒绿陷阱防护）
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const G = (p) => path.join(ROOT, 'cloudfunctions/gardenApi/_src', p)

const WHITELIST = ['u_mtgt7fcs_f79bdeb4', '15E9DEEC51752B45B6EEC695F9F63FBF', 'o-UtV3Wr4mTefBoD97ISYbJSugzg']

const errors = []

function read(p) { return fs.readFileSync(p, 'utf8') }

// ── A. _adminGuard 本体 ──
const guardPath = G('_adminGuard.js')
if (!fs.existsSync(guardPath)) {
  errors.push('[A] _adminGuard.js 不存在（共享守卫被删）')
} else {
  const g = read(guardPath)
  if (!/module\.exports\s*=\s*\{[^}]*isPlatformAdmin/.test(g)) errors.push('[A] _adminGuard.js 未导出 isPlatformAdmin')
  for (const id of WHITELIST) {
    if (!g.includes(`'${id}'`)) errors.push(`[A] _adminGuard.js 白名单缺 ${id}（与 qq-bot-api 同源漂移）`)
  }
  if (!/fail-open/.test(g) && !/一律 false/.test(g)) errors.push('[A] _adminGuard.js 缺 fail-closed 注释约定')
}

// ── B/C. 四个判定点 ──
const CALLSITES = [
  { file: 'checkAdmin/index.js', label: '页面入口判定' },
  { file: 'distributor/index.js', label: '推客商品管理' },
  { file: 'baiduConfigManager/index.js', label: '百度识图配置' },
  { file: 'setUserAdmin/index.js', label: '管理员任命' }
]
let foundCallsites = 0
for (const cs of CALLSITES) {
  const p = G(cs.file)
  if (!fs.existsSync(p)) { errors.push(`[S1] 判定点文件缺失: ${cs.file}`); continue }
  foundCallsites++
  const s = read(p)
  // B. 必须收敛到共享守卫
  if (!s.includes("require('../_adminGuard')")) {
    errors.push(`[B] ${cs.file}（${cs.label}）未 require('../_adminGuard')，管理员判定未收敛`)
  }
  // C1. 不得以「判定形态」裸查 admins 集合（distributor 旧实现特征）：
  // where({ openid }).limit(1).get() 后直接 return 布尔——任命同步（add/remove）是合法用法
  if (/collection\('admins'\)\s*\.\s*where\(\s*\{\s*openid[^}]*\}\s*\)\s*\.\s*limit\(1\)\s*\.\s*get\(\)[\s\S]{0,80}?return\s+res\.data\.length\s*>\s*0/.test(s.replace(/\r\n/g, '\n'))) {
    errors.push(`[C1] ${cs.file} 仍以判定形态裸查 admins 集合（旧实现特征，空集合 ⇒ 全 403）`)
  }
  // C2. 不得裸拼 users.where({...isAdmin:true}) 判定
  if (/collection\('users'\)[\s\S]{0,120}isAdmin:\s*true/.test(s.replace(/\r\n/g, '\n'))) {
    // setUserAdmin 的更新写入是合法用法（更新目标用户），只拦「查询判定」形态：
    // 查询判定特征 = where({ _openid/openid, isAdmin: true }).get()/limit
    const queryJudge = /where\(\s*\{[^}]*isAdmin:\s*true[^}]*\}\s*\)\s*\.\s*(get|limit)/.test(s)
    if (queryJudge) errors.push(`[C2] ${cs.file} 仍裸查 users.isAdmin 判定（旧实现特征，漏白名单）`)
  }
  // C3. checkAdmin handler 不得保留旧「方式1/2/3」注释（_build.py 覆盖回潮特征）
  if (cs.file === 'checkAdmin/index.js' && /方式1：检查 users 集合/.test(s)) {
    errors.push('[C3] checkAdmin/index.js 仍是 flower 老实现（方式1/2/3），未收敛到 _adminGuard')
  }
}
if (foundCallsites < 4) errors.push(`[S1] 只找到 ${foundCallsites}/4 个判定点文件`)

// ── D. qq-bot-api 同源对端 ──
const apiPath = path.join(ROOT, 'cloudfunctions/qq-bot-api/index.js')
if (!fs.existsSync(apiPath)) {
  errors.push('[D] qq-bot-api/index.js 不存在')
} else {
  const a = read(apiPath)
  for (const id of WHITELIST) {
    if (!a.includes(`'${id}'`)) errors.push(`[D] qq-bot-api SUPER_ADMIN_IDS 缺 ${id}（对端漂移）`)
  }
}

// ── S2. 反例注入：删 checkAdmin 的 require 行必须报红 ──
// ⚠️ gardenApi/_src 全目录 CRLF 行尾（flower 拷贝血统）⇒ 锚点正则必须容忍 \r\n
{
  const p = G('checkAdmin/index.js')
  if (fs.existsSync(p)) {
    const s = read(p)
    const mutated = s.replace(/const \{ isPlatformAdmin \} = require\('\.\.\/_adminGuard'\)\r?\n/, '')
    if (mutated === s) {
      errors.push('[S2] 反例注入锚点失效：checkAdmin/index.js 中未找到 _adminGuard require 行')
    } else {
      // 直接对内存字符串复跑 B 段检查（不落盘，避免污染工作区）
      if (mutated.includes("require('../_adminGuard')")) {
        errors.push('[S2] 删除 require 行后仍判「已收敛」（恒绿陷阱）')
      }
    }
  }
}

if (errors.length > 0) {
  console.error(`❌ verify-garden-admin-guard 失败（${errors.length} 项）:`)
  errors.forEach(e => console.error('   ' + e))
  process.exit(1)
}
console.log('✅ verify-garden-admin-guard 通过（4/4 判定点收敛 _adminGuard，白名单与 qq-bot-api 同源，无反例逃逸）')
process.exit(0)
