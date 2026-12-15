#!/usr/bin/env node
/**
 * 守卫：huahuaSeed / gardenSeed 播种数据的「集合契约」与「doc().get() 抛错陷阱」
 *
 * 用法：node scripts/verify-huahua-seed.js
 *
 * 背景（2026-10-16 实机事故）
 *   播种函数早期写法把 `db.collection(x).doc(id).get()` 的返回当判据：
 *       try { const cur = await ...get(); if (cur && cur.data) { skipped++; continue } }
 *       catch (e) { if (e.message 含 'COLLECTION_NOT_EXIST' 或 'collection') { ...add... } else failed++ }
 *   —— 但 **wx-server-sdk 在「文档不存在」时是抛错**（errMsg = "document with _id xxx does not exist"），
 *   这条 errMsg 里既没有 COLLECTION_NOT_EXIST 也没有 'collection'，
 *   于是「首次播种」100% 走进 failed 分支：返回 `新增 0，失败 18`，集合依旧为空，
 *   而外层 `success:false` 极易被忽略 ⇒ 页面静默无数据。
 *   同时这也是「花园商店/装饰/宠物 一直为空」的真实原因（gardenSeed 同一份逻辑）。
 *
 * 断言内容
 *  ① 两个播种函数都**不得**再出现只认集合缺失的旧判据（`COLLECTION_NOT_EXIST`）；
 *     必须显式具备「文档缺失」识别函数，且在 get() 失败处容错为「不存在」而非计失败。
 *     —— 配自证项：把旧写法片段喂给同一个探测函数，必须被判为「有 bug」，否则本守卫自身失效。
 *  ② 注册落点：两个函数都在 cloudbaserc.json 的 functions[] 里。
 *  ③ 数据契约：seed JSON 的查询字段与 gardenApi / 首页 load* 的实际 where 条件逐条对齐
 *     （care_tips.status / featured_wall.isActive / distributor_products.isOnline / flowers.articleUrl≠''）。
 *  ④ 每条种子都必须带 wxml 真正消费的字段，且 _id 唯一（幂等播种的前提）。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const CF = path.join(ROOT, 'cloudfunctions')

let fail = 0
const ok = (s) => console.log('  ✅ ' + s)
const bad = (s) => { fail++; console.log('  ❌ ' + s) }

const read = (p) => fs.readFileSync(p, 'utf8')
const readJson = (p) => JSON.parse(read(p))

/* ── ① 旧判据探测（含自证项） ───────────────────────────── */

// 旧写法特征：唯一认的缺失原因就是集合缺失；且 get() 抛错直接计 failed。
const BUGGY_SNIPPET = `
async function seedCollection(name, items) {
  for (const item of items) {
    const id = item._id
    const { _id, ...data } = item
    try {
      const exist = await db.collection(name).doc(id).get()
      if (exist && exist.data) { result.skipped++; continue }
      await db.collection(name).doc(id).set({ data })
      result.inserted++
    } catch (err) {
      const msg = (err && err.message) || ''
      if (msg.indexOf('COLLECTION_NOT_EXIST') >= 0 || msg.toLowerCase().indexOf('collection') >= 0) {
        await db.collection(name).add({ data: { _id: id, ...data } })
      }
      result.failed++
    }
  }
}
`
// 探测：是否存在「只认集合缺失」的旧判据
function detectLegacyGate(src) { return /COLLECTION_NOT_EXIST/.test(src) }
// 探测：是否具备文档缺失识别能力
function detectDocMissingAwareness(src) {
  const hasFn = /function\s+isDocMissing\s*\(/.test(src)
  const knowsMsg = /does not exist|not exist|not found/i.test(src)
  const tolerant = /catch\s*\([^)]*\)\s*\{\s*[\s\S]{0,80}?exists\s*=\s*false/.test(src.replace(/\r\n/g, '\n'))
  return { hasFn, knowsMsg, tolerant, pass: hasFn && knowsMsg && tolerant }
}

// —— 自证项：探测器必须能抓住旧写法，否则整条断言恒绿 ——
{
  const legacy = detectLegacyGate(BUGGY_SNIPPET)
  const aware = detectDocMissingAwareness(BUGGY_SNIPPET)
  if (legacy && !aware.pass) {
    ok('自证：探测器能识别旧写法（legacy gate 命中，且判定其缺少文档缺失容错）')
  } else {
    bad(`自证失败：探测器对旧写法失效（legacy=${legacy}, aware.pass=${aware.pass}）⇒ 本守卫不可信`)
  }
}

for (const fn of ['huahuaSeed', 'gardenSeed']) {
  const p = path.join(CF, fn, 'index.js')
  if (!fs.existsSync(p)) { bad(`${fn}/index.js 不存在`); continue }
  const src = read(p)
  if (detectLegacyGate(src)) {
    bad(`${fn}/index.js 仍含旧判据 'COLLECTION_NOT_EXIST' ⇒ 首次播种会 100% 判失败（如实机事故）`)
  } else {
    ok(`${fn}/index.js 无旧判据 'COLLECTION_NOT_EXIST'`)
  }
  const aware = detectDocMissingAwareness(src)
  if (aware.pass) {
    ok(`${fn}/index.js 具备文档缺失识别（isDocMissing + 'does not exist' + get() 容错为不存在）`)
  } else {
    bad(`${fn}/index.js 缺少文档缺失识别：hasFn=${aware.hasFn} knowsMsg=${aware.knowsMsg} tolerant=${aware.tolerant}`)
  }
}

/* ── ② cloudbaserc.json 注册 ───────────────────────────── */
{
  const rc = readJson(path.join(ROOT, 'cloudbaserc.json'))
  const names = (rc.functions || []).map((f) => f.name)
  for (const fn of ['huahuaSeed', 'gardenSeed']) {
    if (names.indexOf(fn) >= 0) ok(`cloudbaserc.json 已注册 ${fn}`)
    else bad(`cloudbaserc.json 未注册 ${fn}`)
  }
}

/* ── ③④ 种子数据契约 ───────────────────────────────────── */

// 每条断言：{file, tag, filter(模拟 handler 的 where), requireFields(必带字段), needAtLeast}
const CONTRACTS = [
  {
    file: path.join(CF, 'huahuaSeed', 'flowers.json'),
    tag: 'flowers',
    // 首页 loadDailyFlowers: where({ articleUrl: _.neq('') })
    filter: (x) => typeof x.articleUrl === 'string' && x.articleUrl.trim() !== '',
    requireFields: ['_id', 'name', 'icon', 'images', 'family', 'origin', 'bloomSeason', 'difficulty', 'description', 'articleUrl', 'articleTitle'],
    desc: "articleUrl!==''"
  },
  {
    file: path.join(CF, 'huahuaSeed', 'care_tips.json'),
    tag: 'care_tips',
    // careTipsManager getActiveTips: where({ status:'active' }).orderBy('sort','asc')
    filter: (x) => x.status === 'active',
    requireFields: ['_id', 'icon', 'content', 'title', 'status', 'sort', 'createTime'],
    desc: "status==='active'"
  },
  {
    file: path.join(CF, 'huahuaSeed', 'featured_wall.json'),
    tag: 'featured_wall',
    // featuredWall getFeatured: where({ isActive:true }).orderBy('sortOrder','asc')
    filter: (x) => x.isActive === true,
    requireFields: ['_id', 'plantId', 'plantName', 'plantIcon', 'images', 'caption', 'userName', 'userAvatar', 'officialTag', 'sortOrder', 'likeCount', 'isActive', 'featuredTime'],
    desc: 'isActive===true'
  },
  {
    file: path.join(CF, 'huahuaSeed', 'distributor_products.json'),
    tag: 'distributor_products',
    // distributor getOnlineProducts: where({ isOnline:true }).orderBy('sortOrder','asc').limit(6)
    filter: (x) => x.isOnline === true,
    requireFields: ['_id', 'name', 'imageUrl', 'price', 'commission', 'platform', 'promotionUrl', 'isOnline', 'sortOrder'],
    desc: 'isOnline===true'
  }
]

for (const c of CONTRACTS) {
  if (!fs.existsSync(c.file)) { bad(`${c.tag}: 种子文件不存在 ${c.file}`); continue }
  let arr
  try { arr = readJson(c.file) } catch (e) { bad(`${c.tag}: JSON 解析失败 ${e.message}`); continue }
  if (!Array.isArray(arr) || arr.length === 0) { bad(`${c.tag}: 不是非空数组`); continue }

  // ③ 命中 handler 查询条件的条数必须 > 0（否则页面静默无数据）
  const hit = arr.filter(c.filter)
  if (hit.length > 0) ok(`${c.tag}: 满足 ${c.desc} 的条数 = ${hit.length}`)
  else bad(`${c.tag}: 没有一条满足 ${c.desc} ⇒ 接口会返回空，页面无数据`)

  // ④ 必带字段
  const missing = []
  for (const it of arr) {
    for (const f of c.requireFields) {
      if (!(f in it)) missing.push(`${it._id || '?'}.${f}`)
    }
  }
  if (missing.length === 0) ok(`${c.tag}: 必带字段齐全（${c.requireFields.length} 项）`)
  else bad(`${c.tag}: 缺字段 ${missing.join(', ')}`)

  // ④ _id 唯一（幂等前提）
  const ids = arr.map((x) => x._id)
  if (ids.some((x) => x === undefined)) bad(`${c.tag}: 存在缺少 _id 的条目`)
  else if (new Set(ids).size !== ids.length) bad(`${c.tag}: _id 有重复 ⇒ 播种会互相覆盖`)
  else ok(`${c.tag}: _id 唯一（${ids.length} 条）`)
}

// featured_wall.featuredTime 必须可被 new Date() 解析（handler formatTimeAgo 依赖）
{
  const p = path.join(CF, 'huahuaSeed', 'featured_wall.json')
  if (fs.existsSync(p)) {
    const arr = readJson(p)
    const badOnes = arr.filter((x) => isNaN(new Date(x.featuredTime).getTime())).map((x) => x._id)
    if (badOnes.length === 0) ok('featured_wall: featuredTime 全部可被 Date 解析（formatTimeAgo 可用）')
    else bad(`featured_wall: featuredTime 不可解析 → ${badOnes.join(', ')}（前端会显示空白时间）`)
  }
}

console.log(fail === 0 ? '\n✅ verify-huahua-seed 全部通过' : `\n❌ verify-huahua-seed 失败 ${fail} 项`)
process.exit(fail === 0 ? 0 : 1)
