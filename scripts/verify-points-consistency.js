#!/usr/bin/env node
/**
 * verify-points-consistency.js — 积分系统口径一致性守卫（2026-10-18）
 *
 * 背景：检查整个小程序积分系统时发现三套货币口径并存且多处漂移：
 *   ① users.points = 积分权威（pointsManager/checkinManager/等级全走它）✅
 *   ② users.droplet = 水滴权威（读 droplet??droplets??0，发放双写保兼容）✅
 *      （已有 verify-garden-droplet-canonical.js 锁死）
 *   ③ gold 金币——货币体系已移除，但前端原有 3 处死读取：
 *      tasks.js 展示 rewards.gold 🪙 / index.js 读 result.gold / pointsManager 兼容返回
 *   另：daily_tasks 集合为空 ⇒ tasks 页无任务可显示（已播种 5 条，存档
 *      scripts/data/daily-tasks-seed.json，rewards 只发 points）
 *   数据修复：user_points 镜像 currentPoints=-3 → 42（对齐 users.points 权威值）
 *
 * 锁死内容（代码层）：
 *   A. tasks.js：不得展示 rewards.gold；水滴读取必须单数 droplet（禁 rewards.droplets）
 *   B. index.js：不得读 result.gold（积分只认 points）
 *   C. profile.js：loadUserPoints 必须调 pointsManager（会员等级/积分展示链路在册）
 *   D. profile.wxml：会员徽章行必须存在（等级+积分 UI，「会员与整个小程序同步显示」）
 *   E. 播种存档 scripts/data/daily-tasks-seed.json 必须存在且 rewards 不含 gold
 *
 * 自证项（对变异体调用**判定函数本体**，规则写错恒绿时自证先红）：
 *   S1. 目标文件必须全部找到
 *   S2. 变异1（tasks.js 加回 gold 展示）/ 变异2（index.js 加回 gold 读取）
 *       送进判定函数，必须返回非空错误
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const H = p => path.join(ROOT, 'miniprogram/subpackages/huahua', p)

const errors = []
const targets = {
  tasks: H('user/tasks/tasks/tasks.js'),
  index: H('pages/index/index.js'),
  profile: H('pages/profile/profile.js'),
  profileWxml: H('pages/profile/profile.wxml'),
  seed: path.join(ROOT, 'scripts/data/daily-tasks-seed.json')
}

// ── 判定函数（S2 自证直接复用，防止「守卫正则写错恒绿而自证发现不了」） ──
function judgeTasksSrc(s) {
  const errs = []
  if (/rewards\.gold/.test(s)) errs.push('[A] tasks.js 仍展示 rewards.gold（金币已从货币体系移除）')
  if (/rewards\.droplets/.test(s)) errs.push('[A] tasks.js 读 rewards.droplets（复数）——水滴权威字段是单数 droplet')
  if (!/rewards\.droplet\b/.test(s)) errs.push('[A] tasks.js 未读 rewards.droplet（单数兼容分支丢失）')
  if (!/rewards\.points/.test(s)) errs.push('[A] tasks.js 未展示 rewards.points（积分展示丢失）')
  return errs
}
function judgeIndexSrc(s) {
  const errs = []
  if (/result\.gold/.test(s)) errs.push('[B] index.js 仍读 result.gold（积分只认 points）')
  if (!/result\.points/.test(s)) errs.push('[B] index.js 未读 result.points（首页积分展示断链）')
  return errs
}

const read = p => fs.readFileSync(p, 'utf8')

// ── S1. 目标文件在册 ──
for (const [k, p] of Object.entries(targets)) {
  if (!fs.existsSync(p)) errors.push(`[S1] 目标文件缺失: ${k} → ${path.relative(ROOT, p)}`)
}
if (errors.length) {
  console.error('❌ verify-points-consistency 失败:')
  errors.forEach(e => console.error('   ' + e))
  process.exit(1)
}

// ── 正式判定 ──
errors.push(...judgeTasksSrc(read(targets.tasks)))
errors.push(...judgeIndexSrc(read(targets.index)))
{
  const s = read(targets.profile)
  if (!/name:\s*'pointsManager'/.test(s)) errors.push('[C] profile.js 未调 pointsManager（会员积分加载链路断）')
  if (!/action:\s*'getUserPoints'/.test(s)) errors.push('[C] profile.js 未用 getUserPoints action')
}
{
  const s = read(targets.profileWxml)
  if (!/member-badge-row/.test(s)) errors.push('[D] profile.wxml 缺会员徽章行（等级/积分不同步显示）')
  if (!/userPoints\.levelIcon/.test(s)) errors.push('[D] profile.wxml 未绑定 userPoints.levelIcon')
  if (!/userPoints\.currentPoints/.test(s)) errors.push('[D] profile.wxml 未绑定 userPoints.currentPoints')
}
{
  let seed
  try { seed = JSON.parse(read(targets.seed)) } catch (e) { errors.push('[E] daily-tasks-seed.json 不是合法 JSON'); seed = null }
  if (seed) {
    const tasks = seed.tasks || []
    if (tasks.length < 5) errors.push(`[E] 播种存档任务数 ${tasks.length} < 5（配置残缺）`)
    for (const t of tasks) {
      if (!t.rewards || t.rewards.gold !== undefined) errors.push(`[E] 播种任务 ${t.type} 的 rewards 含 gold（金币已移除）`)
      if (t.rewards && t.rewards.points === undefined) errors.push(`[E] 播种任务 ${t.type} 的 rewards 缺 points`)
    }
  }
}

// ── S2. 双变异注入（送进判定函数本体，必须返回非空错误） ──
{
  const origTasks = read(targets.tasks)
  const m1 = origTasks
    .replace('if (rewards.points) parts.push', 'if (rewards.gold) parts.push(`${rewards.gold}🪙`);\n          if (rewards.points) parts.push')
  if (m1 === origTasks) errors.push('[S2] 变异1 注入失败（锚点失效）')
  else if (judgeTasksSrc(m1).length === 0) errors.push('[S2] 变异1（tasks 加回 gold 展示）未被判定函数抓住（恒绿陷阱）')

  const origIndex = read(targets.index)
  const m2 = origIndex.replace('const points = res.result.points ?? 0;', 'const points = res.result.gold ?? res.result.points ?? 0;')
  if (m2 === origIndex) errors.push('[S2] 变异2 注入失败（锚点失效）')
  else if (judgeIndexSrc(m2).length === 0) errors.push('[S2] 变异2（index 加回 gold 读取）未被判定函数抓住（恒绿陷阱）')
}

if (errors.length > 0) {
  console.error(`❌ verify-points-consistency 失败（${errors.length} 项）:`)
  errors.forEach(e => console.error('   ' + e))
  process.exit(1)
}
console.log('✅ verify-points-consistency 通过（tasks/index 无 gold 死读取、水滴单数、会员徽章在册、播种存档 5 任务无 gold、双变异经判定函数抓住）')
process.exit(0)
