#!/usr/bin/env node
/**
 * sync-qqbot-from-huaahua-index.js
 *
 * 唯一数据源：miniprogram/subpackages/huahua/pages/index/index.js（huahua 首页）
 *
 * 作用：把首页 index.js 的「静态默认/兜底数据」抽取出来，生成 QQ 机器人侧共享模块
 *       cloudfunctions/qq-bot-webhook/huahua_index_data.js 与
 *       cloudfunctions/qq-bot-api/huahua_index_data.js（两份字节一致）。
 *
 * 为什么用 vm 真执行而不是正则扒：
 *   index.js 里的默认数据分散在 data{} 与 loadCareTips/loadDailyFlowers/setDefaultWeather/
 *   calculatePlantStatusForIndex 等方法内部。正则扒数组极易因换行/引号风格漂移而静默取空。
 *   这里用 vm 执行 index.js（把 wx / getApp / require 全部 stub 掉），直接捕获 Page 对象，
 *   再以「云端失败」的场景调用这些方法，让它自己把默认数据 setData 出来 —— 取到的一定是
 *   index.js 运行时真正会用的那份数据。
 *
 * 用法：
 *   node scripts/sync-qqbot-from-huaahua-index.js           # 生成/更新两份模块
 *   node scripts/sync-qqbot-from-huaahua-index.js --check   # 只校验是否与 index.js 同步（不改文件）
 *
 * 守卫：scripts/verify-qqbot-huaahua-sync.js（复用本文件的 extract()）
 */
'use strict'

const fs = require('fs')
const path = require('path')
const vm = require('vm')
const crypto = require('crypto')

const ROOT = path.resolve(__dirname, '..')
const SRC_REAL = path.join(ROOT, 'miniprogram/subpackages/huahua/pages/index/index.js')
const TARGETS = [
  path.join(ROOT, 'cloudfunctions/qq-bot-webhook/huahua_index_data.js'),
  path.join(ROOT, 'cloudfunctions/qq-bot-api/huahua_index_data.js')
]

function assert(cond, msg) {
  if (!cond) throw new Error('[extract] ' + msg)
}

/**
 * 从 index.js 抽取静态兜底数据。
 * 返回结构（全部为 index.js 运行时真实值）：
 *   careTips              5 条默认养护小贴士（careTipsManager 无数据时首页展示的那份）
 *   dailyFlowersFallback  4 条兜底花卉（flowers 集合不可用时的首页兜底）
 *   myPlantsDemo          3 株演示植物（index.js data.myPlants 初值）
 *   userDefaults          默认用户信息（头像/昵称/问候）
 *   weatherDefaults       默认天气（12℃~22℃ / 多云 / 59%）
 *   greetingPhrases       5 条问候语（getGreeting 的 greetings 数组）
 *   plantStatus           植物状态文案（健康 / 新种植）
 */
async function extract() {
  const src = fs.readFileSync(SRC_REAL, 'utf8')

  let captured = null
  const mixinStub = { apply: (o) => o }

  const wxStub = {
    getStorageSync: () => '',
    cloud: {
      // 关键：让 index.js 的 loadDailyFlowers 走 catch 分支 → 暴露兜底数组
      database: () => { throw new Error('stub: database unavailable') },
      // 关键：让 loadCareTips 的云端分支返回空 → 走 defaultTips 分支
      callFunction: async () => ({ result: { success: false } }),
      getTempFileURL: async () => ({ fileList: [] })
    },
    showToast: () => {},
    navigateTo: () => {},
    reLaunch: () => {},
    showNavigationBarLoading: () => {},
    hideNavigationBarLoading: () => {},
    stopPullDownRefresh: () => {},
    setClipboardData: () => {}
  }

  const reqStub = (p) => {
    const s = String(p)
    if (s.includes('themeMixin') || s.includes('page-state-mixin')) return mixinStub
    if (s.includes('lazyCloudFunction')) {
      return { preload() {}, call() { return Promise.reject(new Error('stub')) }, PRIORITY: {} }
    }
    if (s.includes('lunarUtil')) return { getLunarMonthDay() { return {} } }
    if (s.includes('plantDatabase')) return {}
    if (s.includes('location')) {
      return {
        resolveCity: async () => ({ city: '上海', source: 'default' }),
        getCachedCity: () => ({ city: '上海', source: 'default' })
      }
    }
    return {}
  }

  const sandbox = {
    require: reqStub,
    module: { exports: {} },
    exports: {},
    console: { log() {}, warn() {}, error() {} },
    Date, Math, JSON, Array, Object, String, Number, Boolean, RegExp, Error, Promise,
    setTimeout, clearTimeout, setInterval, clearInterval,
    Page: (o) => { captured = o },
    getApp: () => ({ globalData: {} }),
    wx: wxStub,
    process
  }
  sandbox.global = sandbox
  sandbox.globalThis = sandbox

  vm.runInNewContext(src, sandbox, { filename: SRC_REAL })
  assert(captured && captured.data, '未能从 index.js 捕获 Page 对象（Page() 未被调用？）')

  const baseData = JSON.parse(JSON.stringify(captured.data))

  // ── 5 条默认养护小贴士 ──
  const careCtx = {
    data: { careTips: [] },
    setData(p) { Object.assign(this.data, p) },
    ensureCloudReady: async () => ({ success: true }),
    startCareTipTimer() {}
  }
  await captured.loadCareTips.call(careCtx)
  const careTips = careCtx.data.careTips

  // ── 4 条兜底花卉 ──
  const flowerCtx = {
    data: {},
    setData(p) { Object.assign(this.data, p) },
    ensureCloudReady: async () => ({ success: true })
  }
  await captured.loadDailyFlowers.call(flowerCtx)
  const dailyFlowersFallback = flowerCtx.data.dailyFlowers

  // ── 默认天气 ──
  const weatherCtx = { data: {}, setData(p) { Object.assign(this.data, p) } }
  captured.setDefaultWeather.call(weatherCtx)
  const weatherDefaults = weatherCtx.data

  // ── 植物状态文案 ──
  const healthyStatus = captured.calculatePlantStatusForIndex.call({}, {})
  const newPlantStatus = captured.calculatePlantStatusForIndex.call({}, { plantDate: new Date() })

  // ── 问候语（getGreeting 内部数组；锚定在 const greetings = [ ... ]）──
  const greetMatch = src.match(/const greetings\s*=\s*\[([\s\S]*?)\]/)
  assert(greetMatch, '未找到 greetings 数组')
  const greetingPhrases = [...greetMatch[1].matchAll(/'([^']*)'/g)].map(m => m[1])

  // ── 自证：数量必须与 index.js 当前实现一致，取空立刻失败而不是静默生成空模块 ──
  assert(careTips.length === 5, `careTips 期望 5 条，实际 ${careTips.length} 条`)
  assert(dailyFlowersFallback.length === 4, `dailyFlowersFallback 期望 4 条，实际 ${dailyFlowersFallback.length} 条`)
  assert(baseData.myPlants.length === 3, `myPlants 期望 3 条，实际 ${baseData.myPlants.length} 条`)
  assert(greetingPhrases.length === 5, `greetingPhrases 期望 5 条，实际 ${greetingPhrases.length} 条`)
  assert(weatherDefaults.temperature && weatherDefaults.weatherIcon, 'weatherDefaults 抽取失败')
  assert(healthyStatus && healthyStatus.status === 'healthy', 'healthyStatus 抽取失败')
  assert(newPlantStatus && newPlantStatus.status === 'needCare', 'newPlantStatus 抽取失败')

  const data = {
    careTips,
    dailyFlowersFallback,
    myPlantsDemo: baseData.myPlants,
    userDefaults: baseData.userInfo,
    weatherDefaults,
    greetingPhrases,
    plantStatus: {
      healthy: healthyStatus,
      newPlant: newPlantStatus
    }
  }

  // 稳定指纹：内容不变则哈希不变（守卫据此判断是否漂移）
  data._meta = {
    generatedFrom: 'miniprogram/subpackages/huahua/pages/index/index.js',
    sourceHash: crypto.createHash('sha1').update(JSON.stringify(data)).digest('hex')
  }
  return data
}

function render(data) {
  return [
    '// huahua_index_data.js —— 自动生成，请勿手改',
    '// 数据源：miniprogram/subpackages/huaahua/pages/index/index.js（huahua 首页）',
    '// 用途：QQ 机器人回复层的同源静态兜底（运行时优先读云端同源数据，取不到才用这里）',
    '// 重新生成：node scripts/sync-qqbot-from-huaahua-index.js',
    '// 守卫：scripts/verify-qqbot-huaahua-sync.js',
    'const DATA = ' + JSON.stringify(data, null, 2),
    '',
    'module.exports = DATA',
    ''
  ].join('\n')
}

function readTarget(file) {
  try { return fs.readFileSync(file, 'utf8') } catch (e) { return null }
}

async function main() {
  const check = process.argv.includes('--check')
  const data = await extract()
  const body = render(data)

  let drift = 0
  for (const f of TARGETS) {
    const cur = readTarget(f)
    if (cur === body) {
      console.log('✅ 已同步 ' + path.relative(ROOT, f))
    } else {
      drift++
      if (check) {
        console.error('❌ 与 index.js 不同步 ' + path.relative(ROOT, f))
      } else {
        fs.writeFileSync(f, body, 'utf8')
        console.log('✍️  已写入 ' + path.relative(ROOT, f))
      }
    }
  }

  if (check) {
    if (drift) {
      console.error('\n有 ' + drift + ' 个目标文件与 index.js 不同步，请运行：node scripts/sync-qqbot-from-huaahua-index.js')
      process.exit(1)
    }
    console.log('✅ 全部目标文件与 index.js 同步（sourceHash=' + data._meta.sourceHash + '）')
  } else {
    console.log('\n✅ 完成，sourceHash=' + data._meta.sourceHash)
  }
}

module.exports = { extract, render, TARGETS, SRC_REAL }

if (require.main === module) {
  main().catch(e => { console.error(e && e.stack || e); process.exit(1) })
}
