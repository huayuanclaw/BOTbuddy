#!/usr/bin/env node
/**
 * 内容池采集 / 规范化 / 注入器
 * ────────────────────────────────────────────────────────────────────
 * 背景：用户要求「一年 365 天，每天介绍一种花卉不能重复」⇒ 池子要 ≥366 条。
 * 这么大的量再硬编码进 index.js 就不可维护了，所以池子外置成 JSON，
 * 由本脚本负责「合并 → 规范化 → 去重 → 校验 → 注入」。
 *
 * ⚠️ 为什么叫「采集」而不是「爬虫」：
 *   字段级内容（花语 / 养护 / 冷知识）在公开网页上**没有结构化数据**，爬不到。
 *   所以分工是：**名录**可以自动采集（见 candidates），**字段内容**必须人工/模型补全。
 *   本脚本负责把两部分拼起来并保证质量，不假装能全自动。
 *
 * 目录约定
 *   data/harvest/flowers-seed.json        种子（人工审过，永远优先）
 *   data/harvest/flowers-batch-*.json     后续批次（可多批，按文件名序合并）
 *   data/harvest/plantcare-seed.json
 *   data/harvest/plantcare-batch-*.json
 *   data/harvest/candidates.txt           候选名录（一行一个：`名字` 或 `名字|别名`）
 *   → cloudfunctions/qq-bot-api/data/flower-pool.json
 *   → cloudfunctions/qq-bot-api/data/plantcare-pool.json
 *
 * 用法
 *   node scripts/harvest-pools.js build [--dry]      合并分片并注入云函数（--dry 只报不写）
 *   node scripts/harvest-pools.js report             质量报告（条数/缺失/重复/覆盖天数）
 *   node scripts/harvest-pools.js candidates         候选名录 vs 现有池 → 输出缺口
 *   node scripts/harvest-pools.js migrate            从 index.js 抽取现池，重建 seed（一次性）
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const HARVEST = path.join(ROOT, 'data', 'harvest')
const OUT = path.join(ROOT, 'cloudfunctions', 'qq-bot-api', 'data')
const API = path.join(ROOT, 'cloudfunctions', 'qq-bot-api', 'index.js')

// 一年按闰年算 ⇒ 池子下限 366。少一条，第 367 天必然重复。
const MIN_POOL = 366

const FLOWER_FIELDS = ['name', 'alias', 'family', 'bloom', 'light', 'water', 'meaning', 'care', 'tip']
const FLOWER_REQUIRED = ['name', 'family', 'bloom', 'light', 'water', 'meaning', 'care']
// 单字段长度上限：超了在群里会被截断，也会让卡片变形
const MAX_LEN = { name: 12, alias: 12, family: 24, bloom: 16, light: 16, water: 20, meaning: 20, care: 40, tip: 60 }

function readJson (p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch (e) { return null }
}
function listBatches (prefix) {
  if (!fs.existsSync(HARVEST)) return []
  return fs.readdirSync(HARVEST)
    .filter(f => new RegExp('^' + prefix + '-batch-.*\\.json$').test(f))
    .sort()
}
function itemsOf (obj) {
  if (!obj) return []
  if (Array.isArray(obj)) return obj
  if (Array.isArray(obj.items)) return obj.items
  return []
}

// ── 规范化 ────────────────────────────────────────────────────────
function normStr (v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim()
}
function normFlower (raw) {
  const o = {}
  for (const k of FLOWER_FIELDS) o[k] = normStr(raw && raw[k])
  // 名字里混进的括号说明（如「月季（切花）」）拆到 alias，避免同名不同写法
  const m = o.name.match(/^(.+?)[（(](.+?)[)）]$/)
  if (m) { o.name = m[1].trim(); if (!o.alias) o.alias = m[2].trim() }
  return o
}
function normCare (raw) {
  const s = typeof raw === 'string' ? raw : normStr(raw && raw.text)
  return s.replace(/\s+/g, ' ').trim()
}

// ── 校验 ──────────────────────────────────────────────────────────
function checkFlower (o, idx, from) {
  const errs = []
  for (const k of FLOWER_REQUIRED) if (!o[k]) errs.push('缺字段 ' + k)
  for (const k of FLOWER_FIELDS) {
    const cap = MAX_LEN[k]
    if (cap && o[k] && o[k].length > cap) errs.push(k + ' 过长(' + o[k].length + '>' + cap + ')')
  }
  if (/\s/.test(o.name)) errs.push('name 含空格')
  return errs.map(e => `[${from}#${idx}] ${o.name || '?'}: ${e}`)
}
function checkCare (s, idx, from) {
  const errs = []
  if (!s) errs.push('空条目')
  if (s.length < 12) errs.push('过短(<12字)，信息量不足')
  if (s.length > 80) errs.push('过长(>80字，群里会被截断)')
  return errs.map(e => `[${from}#${idx}] ${s.slice(0, 20)}…: ${e}`)
}

// ── 合并（种子优先，批次按文件名序；后到的重名条目丢弃）────────────
function mergeFlowers () {
  const seed = readJson(path.join(HARVEST, 'flowers-seed.json'))
  const out = []
  const seenName = new Map()   // 规范化 name → 条目
  const seenAlias = new Map()  // 别名 → 正主名（跨条目撞别名也算重复）
  const dups = []

  const push = (raw, from, idx) => {
    const o = normFlower(raw)
    if (!o.name) return
    const key = o.name
    if (seenName.has(key)) { dups.push(`[${from}#${idx}] 重名 ${key}`); return }
    if (seenAlias.has(key)) { dups.push(`[${from}#${idx}] 与「${seenAlias.get(key)}」的别名撞车 ${key}`); return }
    if (o.alias && seenName.has(o.alias)) { dups.push(`[${from}#${idx}] 别名 ${o.alias} 已是另一条的正名`); return }
    out.push(o)
    seenName.set(key, o)
    if (o.alias) seenAlias.set(o.alias, key)
  }

  itemsOf(seed).forEach((r, i) => push(r, 'seed', i))
  for (const f of listBatches('flowers')) {
    itemsOf(readJson(path.join(HARVEST, f))).forEach((r, i) => push(r, f, i))
  }

  const errs = []
  out.forEach((o, i) => { checkFlower(o, i, 'merged').forEach(e => errs.push(e)) })
  return { items: out, dups, errs }
}

function mergeCares () {
  const seed = readJson(path.join(HARVEST, 'plantcare-seed.json'))
  const out = []
  const seen = new Set()
  const dups = []
  const push = (raw, from, idx) => {
    const s = normCare(raw)
    if (!s) return
    // 去重按「去掉标点后的前 24 字」——只防整句照抄，不防同主题不同表述
    const key = s.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '').slice(0, 24)
    if (seen.has(key)) { dups.push(`[${from}#${idx}] 重复 ${s.slice(0, 24)}…`); return }
    seen.add(key)
    out.push(s)
  }
  itemsOf(seed).forEach((r, i) => push(r, 'seed', i))
  for (const f of listBatches('plantcare')) {
    itemsOf(readJson(path.join(HARVEST, f))).forEach((r, i) => push(r, f, i))
  }
  const errs = []
  out.forEach((s, i) => { checkCare(s, i, 'merged').forEach(e => errs.push(e)) })
  return { items: out, dups, errs }
}

// ── 命令 ──────────────────────────────────────────────────────────
function cmdBuild (dry) {
  const F = mergeFlowers()
  const C = mergeCares()
  const problems = [].concat(F.errs, C.errs)

  console.log('── 采集结果 ─────────────────────────────')
  console.log('花卉池：' + F.items.length + ' 条' + (F.items.length >= MIN_POOL ? ` ✅ ≥${MIN_POOL}（可覆盖闰年一整年）` : ` ❌ 不足 ${MIN_POOL}，还差 ${MIN_POOL - F.items.length} 条`))
  console.log('养护池：' + C.items.length + ' 条' + (C.items.length >= MIN_POOL ? ` ✅ ≥${MIN_POOL}` : ` ❌ 不足 ${MIN_POOL}，还差 ${MIN_POOL - C.items.length} 条`))
  if (F.dups.length) { console.log('\n重名丢弃（花卉）：'); F.dups.slice(0, 30).forEach(d => console.log('  ' + d)); if (F.dups.length > 30) console.log('  …共 ' + F.dups.length + ' 条') }
  if (C.dups.length) { console.log('\n重复丢弃（养护）：'); C.dups.slice(0, 30).forEach(d => console.log('  ' + d)); if (C.dups.length > 30) console.log('  …共 ' + C.dups.length + ' 条') }
  if (problems.length) { console.log('\n字段问题：'); problems.slice(0, 40).forEach(d => console.log('  ' + d)); if (problems.length > 40) console.log('  …共 ' + problems.length + ' 条') }

  if (dry) { console.log('\n[dry] 未写文件'); return !problems.length }
  if (problems.length) { console.log('\n❌ 有问题条目，拒绝注入（先修再跑）'); return false }

  fs.mkdirSync(OUT, { recursive: true })
  const stamp = new Date().toISOString().slice(0, 10)
  fs.writeFileSync(path.join(OUT, 'flower-pool.json'),
    JSON.stringify({ version: stamp, count: F.items.length, items: F.items }, null, 2))
  fs.writeFileSync(path.join(OUT, 'plantcare-pool.json'),
    JSON.stringify({ version: stamp, count: C.items.length, items: C.items }, null, 2))
  console.log('\n✅ 已注入：cloudfunctions/qq-bot-api/data/{flower,plantcare}-pool.json')
  return true
}

function cmdReport () {
  const F = readJson(path.join(OUT, 'flower-pool.json'))
  const C = readJson(path.join(OUT, 'plantcare-pool.json'))
  const fi = itemsOf(F), ci = itemsOf(C)
  console.log('── 线上池质量报告 ───────────────────────')
  console.log('花卉池  ' + fi.length + ' 条  ' + (fi.length >= MIN_POOL ? '✅' : '❌ 差 ' + (MIN_POOL - fi.length)))
  console.log('养护池  ' + ci.length + ' 条  ' + (ci.length >= MIN_POOL ? '✅' : '❌ 差 ' + (MIN_POOL - ci.length)))
  const miss = {}
  for (const k of FLOWER_FIELDS) miss[k] = fi.filter(o => !String(o[k] || '').trim()).length
  console.log('\n花卉字段缺失数：' + Object.keys(miss).map(k => k + '=' + miss[k]).join('  '))
  const len = (arr, f) => { const v = arr.map(f).filter(Boolean); return v.length ? (v.reduce((a, b) => a + b.length, 0) / v.length).toFixed(1) : 0 }
  console.log('平均长度：name=' + len(fi, o => o.name) + ' care=' + len(fi, o => o.care) + ' tip=' + len(fi, o => o.tip) + ' / 养护=' + len(ci, s => s))
  console.log('\n覆盖天数：花卉可连续 ' + fi.length + ' 天不重复，养护可连续 ' + ci.length + ' 天不重复')
}

function cmdCandidates () {
  const p = path.join(HARVEST, 'candidates.txt')
  if (!fs.existsSync(p)) { console.log('无 candidates.txt'); return false }
  const cur = new Set(mergeFlowers().items.map(o => o.name))
  const curAlias = new Set(mergeFlowers().items.map(o => o.alias).filter(Boolean))
  const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'))
  const have = [], gap = []
  for (const line of lines) {
    const name = line.split('|')[0].trim()
    if (!name) continue
    ;(cur.has(name) || curAlias.has(name) ? have : gap).push(name)
  }
  console.log('候选名录 ' + lines.length + ' 个名字')
  console.log('  已在池中：' + have.length)
  console.log('  缺口（待补）：' + gap.length)
  if (gap.length) console.log('\n缺口清单：\n' + gap.join('\n'))
  return true
}

function cmdMigrate () {
  const src = fs.readFileSync(API, 'utf8').replace(/\r\n/g, '\n').split('\n')
  const find = (decl) => {
    for (let i = 0; i < src.length; i++) {
      if (src[i].indexOf(decl) === 0) {
        for (let j = i; j < src.length; j++) if (src[j] === ']') return src.slice(i, j + 1).join('\n')
        return null
      }
    }
    return null
  }
  const grab = (txt) => { const i = txt.indexOf('['); return eval('(' + txt.slice(i) + ')') }
  const F = grab(find('const _FLOWERS = ['))
  const C = grab(find('const _PLANTCARE = ['))
  fs.mkdirSync(HARVEST, { recursive: true })
  fs.writeFileSync(path.join(HARVEST, 'flowers-seed.json'), JSON.stringify({ version: new Date().toISOString().slice(0, 10), source: 'migrated from index.js', items: F }, null, 2))
  fs.writeFileSync(path.join(HARVEST, 'plantcare-seed.json'), JSON.stringify({ version: new Date().toISOString().slice(0, 10), source: 'migrated from index.js', items: C }, null, 2))
  console.log('migrate: flowers=' + F.length + ' plantcare=' + C.length)
  return true
}

// ── 入口 ──────────────────────────────────────────────────────────
const cmd = process.argv[2] || 'build'
const dry = process.argv.indexOf('--dry') >= 0
const ok = ({
  build: () => cmdBuild(dry),
  report: cmdReport,
  candidates: cmdCandidates,
  migrate: cmdMigrate
}[cmd] || (() => { console.log('未知命令 ' + cmd); return false }))()
process.exit(ok === false ? 1 : 0)
