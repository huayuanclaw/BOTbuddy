#!/usr/bin/env node
/**
 * verify-qqbot-huaahua-sync.js
 *
 * 同源一致性守卫：QQ 机器人回复层不得再各自独立硬编码花卉数据，
 * 必须统一走与 huahua 首页 index.js 同源的数据源。
 *
 * 检查项（全部为「正向存在性」断言，避免否定断言恒绿陷阱）：
 *   1. 两份 huahua_index_data.js（webhook 与 api）存在且字节一致
 *   2. 模块 _meta.sourceHash 与「重新 vm 执行 index.js 抽取」得到的哈希一致（防漂移自证）
 *   3. garden_bridge.js 暴露 flower/info 与 flower/list 同源读取，且直接读 flowers 集合
 *   4. qq-bot-webhook/index.js 的 _pcFlower / _pcFlowerMeaning / _pcLuckyFlower 均 cloud-first
 *      （函数体内出现 _flowerCloud / _flowerListCloud 调用）
 *   5. qq-bot-webhook/index.js 真正 require 并消费 huahua_index_data（非死文件）
 *
 * 用法：node scripts/verify-qqbot-huaahua-sync.js
 */

'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const WEBHOOK = path.join(ROOT, 'cloudfunctions/qq-bot-webhook')
const API = path.join(ROOT, 'cloudfunctions/qq-bot-api')
const MOD_WEBHOOK = path.join(WEBHOOK, 'huahua_index_data.js')
const MOD_API = path.join(API, 'huahua_index_data.js')
const BRIDGE = path.join(WEBHOOK, 'garden_bridge.js')
const WEBHOOK_INDEX = path.join(WEBHOOK, 'index.js')
const GENERATOR = path.join(__dirname, 'sync-qqbot-from-huaahua-index.js')

const failures = []
function check (cond, msg) { if (!cond) failures.push(msg) }
function read (p) { try { return fs.readFileSync(p, 'utf8') } catch (e) { return null } }

// 从某函数起始位置按大括号匹配抽取其完整函数体（最稳健，不依赖注释锚点）
function extractFnBody (src, startIdx) {
  const i = src.indexOf('{', startIdx)
  if (i < 0) return ''
  let depth = 0
  for (let j = i; j < src.length; j++) {
    const c = src[j]
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(i + 1, j) }
  }
  return ''
}

async function main () {
  // ── 1. 双份模块存在且字节一致 ──
  const a = read(MOD_WEBHOOK)
  const b = read(MOD_API)
  check(a !== null, '缺少 ' + path.relative(ROOT, MOD_WEBHOOK))
  check(b !== null, '缺少 ' + path.relative(ROOT, MOD_API))
  if (a !== null && b !== null) {
    check(a === b, '两份 huahua_index_data.js 内容不一致（应字节一致）')
  }

  // ── 2. sourceHash 与重新抽取一致（防漂移自证）──
  let modHash = null
  try {
    const mod = require(MOD_WEBHOOK)
    modHash = mod && mod._meta && mod._meta.sourceHash
  } catch (e) { /* 下方统一报错 */ }
  check(!!modHash, 'huahua_index_data.js 缺少 _meta.sourceHash')

  let liveHash = null
  try {
    const gen = require(GENERATOR)
    const data = await gen.extract()
    liveHash = data && data._meta && data._meta.sourceHash
  } catch (e) {
    failures.push('重新执行 index.js 抽取失败（index.js 结构可能已变，需运行 generator 重新生成）：' + (e && e.message))
  }
  if (modHash && liveHash) {
    check(modHash === liveHash,
      'sourceHash 漂移：模块=' + modHash + ' 实际抽取=' + liveHash + '（请运行 node scripts/sync-qqbot-from-huaahua-index.js）')
  }

  // ── 3. bridge 暴露同源读取 ──
  const bridge = read(BRIDGE)
  check(bridge !== null, '缺少 ' + path.relative(ROOT, BRIDGE))
  if (bridge) {
    check(bridge.includes("'flower/info'"), 'garden_bridge.js 未暴露 flower/info 同源读取')
    check(bridge.includes("'flower/list'"), 'garden_bridge.js 未暴露 flower/list 同源读取')
    check(bridge.includes("collection('flowers')"), 'garden_bridge.js 未直接读 flowers 集合（应与 huahua 首页 index.js 同源）')
    check(bridge.includes('_normalizeFlower'), 'garden_bridge.js 缺少 _normalizeFlower 归一化')
  }

  // ── 4. 回复层 cloud-first ──
  const idx = read(WEBHOOK_INDEX)
  check(idx !== null, '缺少 ' + path.relative(ROOT, WEBHOOK_INDEX))
  if (idx) {
    const pcFlowerStart = idx.indexOf('async function _pcFlower(arg, ctx)')
    const pcMeaningStart = idx.indexOf('async function _pcFlowerMeaning(arg, ctx)')
    const pcLuckyStart = idx.indexOf('async function _pcLuckyFlower(ctx)')

    check(pcFlowerStart >= 0, '_pcFlower 签名未改为 async(arg, ctx)')
    check(pcMeaningStart >= 0, '_pcFlowerMeaning 签名未改为 async(arg, ctx)')
    check(pcLuckyStart >= 0, '_pcLuckyFlower 未找到')

    if (pcFlowerStart >= 0) {
      const body = extractFnBody(idx, pcFlowerStart)
      check(body.includes('_flowerCloud(') || body.includes('_flowerListCloud('),
        '_pcFlower 未优先走云端同源（应调用 _flowerCloud / _flowerListCloud）')
    }
    if (pcMeaningStart >= 0) {
      const body = extractFnBody(idx, pcMeaningStart)
      check(body.includes('_flowerCloud(') || body.includes('_flowerListCloud('),
        '_pcFlowerMeaning 未优先走云端同源（应调用 _flowerCloud / _flowerListCloud）')
    }
    if (pcLuckyStart >= 0) {
      const body = extractFnBody(idx, pcLuckyStart)
      check(body.includes('_flowerListCloud('),
        '_pcLuckyFlower 未优先走云端同源（应调用 _flowerListCloud）')
    }

    // ── 5. 生成模块被真正消费 ──
    check(idx.includes("require('./huahua_index_data')"), 'qq-bot-webhook/index.js 未 require huahua_index_data')
    check(/[^A-Za-z0-9_]HUA\s*\./.test(idx), 'qq-bot-webhook/index.js 未消费 huahua_index_data（HUA. 调用缺失）')
  }

  // ── 结论 ──
  if (failures.length) {
    console.error('❌ verify-qqbot-huaahua-sync 失败（' + failures.length + ' 项）：')
    for (const f of failures) console.error('  - ' + f)
    process.exit(1)
  }
  console.log('✅ verify-qqbot-huaahua-sync 全部通过：QQ 机器人回复层已统一走 huahua 首页同源数据源')
}

main().catch(e => { console.error(e && e.stack || e); process.exit(1) })
