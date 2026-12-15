#!/usr/bin/env node
/**
 * verify-no-fake-openid.js — 「生产数据写入前必须拿真实 openid」守卫（2026-10-18）
 *
 * 事故背景：my_garden 集合发现 5 条 temp_ 假 openid 记录（月季/绣球花×3/雏菊）。
 *   myGarden 等 9 个页面原来用 quickFixLogin.bypassLoginCheck 兜底身份：storage 无
 *   openid 时生成 `temp_<时间戳>_<随机>` 假 openid 写入生产集合 ⇒ 用户真正登录后
 *   （真 openid 入 storage）loadPlants 按真 openid 查不到 ⇒ 表现为「添加的花卉但是
 *   没有保存」（实为假 openid 写库、真 openid 查库的身份漂移）。主人 2026-10-15 添加的
 *   「雏菊」即此形态（已数据迁移至真 openid）。
 *
 * 锁死内容：
 *   ① utils/ensureRealOpenid.js 必须存在且导出 ensureRealOpenid（storage 真 openid →
 *      login 云函数 → null 三档，绝不返回 temp_ 假身份）
 *   ② subpackages/huahua 下所有页面 js **不得** require quickFixLogin / 调用
 *      bypassLoginCheck / quickFixLogin（quickFixLogin.js 自身定义除外）
 *   ③ 假 openid 前缀黑名单（temp_/test_/fix_）必须在 ensureRealOpenid.js 中在册
 *
 * 自证项：
 *   S1. 必须至少扫到 N 个页面文件（walk 失效即红）
 *   S2. 变异注入：给 myGarden.js 临时副本加回 bypassLoginCheck 调用，必须报红
 */
'use strict'

const fs = require('fs')
const path = require('path')

const MINI_ROOT = path.resolve(__dirname, '..', 'miniprogram')
const HUAHUA = path.join(MINI_ROOT, 'subpackages/huahua')

const errors = []

function walk(dir, out = []) {
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) { return out }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '.git') continue
      walk(p, out)
    } else if (e.name.endsWith('.js')) out.push(p)
  }
  return out
}
const relOf = p => path.relative(MINI_ROOT, p).replace(/\\/g, '/')

// ── ① ensureRealOpenid 工具本体 ──
const toolPath = path.join(HUAHUA, 'utils/ensureRealOpenid.js')
if (!fs.existsSync(toolPath)) {
  errors.push('① utils/ensureRealOpenid.js 不存在（真实身份获取工具被删）')
} else {
  const t = fs.readFileSync(toolPath, 'utf8')
  if (!/module\.exports\s*=\s*\{[^}]*ensureRealOpenid/.test(t)) errors.push('① ensureRealOpenid.js 未导出 ensureRealOpenid')
  for (const p of ['temp_', 'test_', 'fix_']) {
    if (!t.includes(`'${p}'`)) errors.push(`① ensureRealOpenid.js 假 openid 前缀黑名单缺 ${p}`)
  }
  if (!/wx\.cloud\.callFunction/.test(t)) errors.push('① ensureRealOpenid.js 未走 login 云函数（可能又退回假身份）')
}

// ── ② 页面不得用 quickFixLogin ──
const pageDirs = [path.join(HUAHUA, 'pages'), path.join(HUAHUA, 'user')]
const pageFiles = []
for (const d of pageDirs) {
  for (const f of walk(d)) {
    if (!f.endsWith('quickFixLogin.js')) pageFiles.push(f)
  }
}
if (pageFiles.length === 0) errors.push('[S1] huahua 页面收集为 0，walk 路径失效')
for (const f of pageFiles) {
  const s = fs.readFileSync(f, 'utf8')
  if (/require\(['"][^'"]*quickFixLogin['"]\)/.test(s)) {
    errors.push(`② ${relOf(f)} 仍 require quickFixLogin（假 openid 来源）`)
  }
  // 调用检测：bypassLoginCheck( / quickFixLogin( （排除注释行）
  const lines = s.split(/\r\n|\n/)
  lines.forEach((line, i) => {
    const stripped = line.replace(/^\s*\/\/.*/, '').replace(/\/\/[^'"`]*$/, '')
    if (/\b(bypassLoginCheck|quickFixLogin)\s*\(/.test(stripped)) {
      errors.push(`② ${relOf(f)}:${i + 1} 仍调用 bypassLoginCheck/quickFixLogin`)
    }
  })
}

// ── S2. 变异注入：myGarden 加回 bypassLoginCheck 必须报红 ──
{
  const p = path.join(HUAHUA, 'pages/myGarden/myGarden.js')
  if (!fs.existsSync(p)) {
    errors.push('[S2] myGarden.js 不存在，变异基准失效')
  } else {
    const s = fs.readFileSync(p, 'utf8')
    // 注入1：require 行
    const m1 = s.replace(
      "const { ensureRealOpenid } = require('../../utils/ensureRealOpenid')",
      "const { ensureRealOpenid } = require('../../utils/ensureRealOpenid')\nconst { bypassLoginCheck } = require('../../utils/quickFixLogin')"
    )
    const caught1 = m1 !== s && /require\(['"][^'"]*quickFixLogin['"]\)/.test(m1)
    if (!caught1) errors.push('[S2] 变异1（加回 quickFixLogin require）未被抓住（恒绿陷阱）')
    // 注入2：调用行
    const m2 = s.replace('const openid = await ensureRealOpenid()', 'const openid = (await bypassLoginCheck(\'我的花园\')).openid')
    const caught2 = m2 !== s && /\bbypassLoginCheck\s*\(/.test(m2.split(/\r\n|\n/).filter(l => !/^\s*\/\//.test(l)).join('\n'))
    if (!caught2) errors.push('[S2] 变异2（加回 bypassLoginCheck 调用）未被抓住（恒绿陷阱）')
  }
}

if (errors.length > 0) {
  console.error(`❌ verify-no-fake-openid 失败（${errors.length} 项）:`)
  errors.forEach(e => console.error('   ' + e))
  console.error(`   扫描页面: ${pageFiles.length}`)
  process.exit(1)
}
console.log(`✅ verify-no-fake-openid 通过（${pageFiles.length} 页无假 openid 路径，ensureRealOpenid 三档链路在册，双变异注入被抓住）`)
process.exit(0)
