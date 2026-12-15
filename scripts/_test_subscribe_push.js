// 离线测试：加载真实的 pages/subscribe/push/index.js，
// 用 mock 的 wx + 云函数来验证「立即执行（推送）」整条前端链路是否正确。
//
// 注：2026-10-08 重构把「定时内容推送」从 subscribe/index 抽离成独立子页
//     pages/subscribe/push/index，runPushTask 等推送逻辑随之迁移到该子页，
//     故本测试改测 push/index 页面。
// 不依赖网络 / CloudBase 凭证 —— 直接验证前端代码与云端返回结构的契约。
//
// 运行：node scripts/_test_subscribe_push.js

const path = require('path')

// ── 1) 全局 mock ──
const toasts = []
let loadingShown = 0
let loadingHidden = 0

// 通用云函数 mock：严格按照微信运行时行为 —— 既 resolve 返回的 Promise，又调用 success 回调
// （request.js 正是依赖 success 回调来 resolve 自身 Promise 的）。
function mockCloud(action, opts) {
  let result
  if (action === 'task/list') {
    result = { ok: true, data: { list: [] } }
  } else if (action === 'task/run') {
    // 模拟 handleTaskRun 的真实返回结构（2 成功 / 1 失败，含一个频道目标）
    result = {
      ok: true, message: '执行完成', data: {
        successCount: 2, failCount: 1, totalGroups: 2, totalChannels: 1, totalTargets: 3,
        results: [
          { type: 'group', targetId: 'g1', success: true },
          { type: 'group', targetId: 'g2', success: false, error: '正文为空' },
          { type: 'channel', targetId: 'c1', success: true, note: '已提交安全审核' }
        ]
      }
    }
  } else {
    result = { ok: true, data: {} }
  }
  if (typeof opts.success === 'function') opts.success({ result })
}

const wx = {
  getStorageSync: (k) => (k === 'session_token' ? 'TEST_TOKEN' : ''),
  setStorageSync: () => {},
  removeStorageSync: () => {},
  reLaunch: () => {},
  showLoading: () => { loadingShown++ },
  hideLoading: () => { loadingHidden++ },
  showToast: (o) => toasts.push(o),
  showModal: (o) => { if (o && o.success) o.success({ confirm: true }) },
  cloud: {
    callFunction: (opts) => {
      const action = (opts && opts.data && opts.data.action) || ''
      return new Promise((resolve) => { mockCloud(action, opts); resolve({ result: (opts.__result || {}) }) })
    }
  }
}
global.wx = wx
global.getApp = () => ({ globalData: { cloudMode: true, userLogin: { userId: 'U1' }, userInfo: {} } })
global.getCurrentPages = () => [{ route: 'subscribe/push/index' }]
global.Page = (cfg) => { global.__pageCfg = cfg }

// ── 2) 加载真实页面模块 ──
require(path.resolve(__dirname, '../miniprogram/pages/subscribe/push/index.js'))
const captured = global.__pageCfg
if (!captured) { console.error('FAIL: Page(config) 未被调用'); process.exitCode = 1; return }

// ── 3) 构造页面实例 ──
const page = Object.assign({}, captured, { data: Object.assign({}, captured.data) })
page.setData = function (patch) {
  Object.keys(patch || {}).forEach((k) => {
    const parts = k.split('.')
    if (parts.length === 1) this.data[k] = patch[k]
    else {
      let o = this.data
      for (let i = 0; i < parts.length - 1; i++) {
        if (typeof o[parts[i]] !== 'object' || o[parts[i]] == null) o[parts[i]] = {}
        o = o[parts[i]]
      }
      o[parts[parts.length - 1]] = patch[k]
    }
  })
}
Object.keys(captured).forEach((k) => {
  if (typeof captured[k] === 'function') page[k] = captured[k].bind(page)
})

// ── 4) 运行测试 ──
function resetCounters() { toasts.length = 0; loadingShown = 0; loadingHidden = 0 }

async function main() {
  let allPass = true

  // 测试 1：成功路径（云端 2 成功 / 1 失败）
  resetCounters()
  console.log('测试 1：runPushTask 成功路径（云端返回 2 成功 / 1 失败）')
  await page.runPushTask({ currentTarget: { dataset: { id: 'T1' } } })
  const t1 = toasts[toasts.length - 1]
  const pass1 = t1 && /已发送 2 个目标/.test(t1.title) && /1 个失败/.test(t1.title)
    && loadingShown === 1 && loadingHidden === 1
  console.log('  -> toast:', JSON.stringify(t1 && t1.title), '| loading 配对:', loadingShown + '/' + loadingHidden, '|', pass1 ? 'PASS' : 'FAIL')
  allPass = allPass && pass1

  // 测试 2：云端 ok=false（业务失败）
  resetCounters()
  wx.cloud.callFunction = (opts) => { opts.__result = { ok: false, message: '该任务没有推送目标', code: 400 }; if (opts.success) opts.success({ result: opts.__result }) }
  console.log('测试 2：云端返回 ok=false（业务失败）')
  await page.runPushTask({ currentTarget: { dataset: { id: 'T2' } } })
  const t2 = toasts[toasts.length - 1]
  const pass2 = t2 && t2.title === '该任务没有推送目标' && loadingHidden === 1
  console.log('  -> toast:', JSON.stringify(t2 && t2.title), '| loading 已隐藏:', loadingHidden === 1, '|', pass2 ? 'PASS' : 'FAIL')
  allPass = allPass && pass2

  // 测试 3：云函数调用失败（网络/超时，fail 回调）
  resetCounters()
  wx.cloud.callFunction = (opts) => { if (opts.fail) opts.fail(new Error('网络请求失败')) }
  console.log('测试 3：云函数调用失败（reject）')
  await page.runPushTask({ currentTarget: { dataset: { id: 'T3' } } })
  const t3 = toasts[toasts.length - 1]
  const pass3 = t3 && /网络请求失败/.test(t3.title) && loadingHidden === 1
  console.log('  -> toast:', JSON.stringify(t3 && t3.title), '| loading 已隐藏:', loadingHidden === 1, '|', pass3 ? 'PASS' : 'FAIL')
  allPass = allPass && pass3

  // 测试 4：id 缺失（前端不拦 id，交给云端判 400 —— 这里验证不会崩溃）
  resetCounters()
  wx.cloud.callFunction = (opts) => { opts.__result = { ok: true, message: '执行完成', data: { successCount: 0, failCount: 0, totalTargets: 0, results: [] } }; if (opts.success) opts.success({ result: opts.__result }) }
  console.log('测试 4：id 缺失（不崩溃，走云端校验）')
  await page.runPushTask({ currentTarget: { dataset: {} } })
  const t4 = toasts[toasts.length - 1]
  const pass4 = t4 && /已发送 0 个目标/.test(t4.title)
  console.log('  -> toast:', JSON.stringify(t4 && t4.title), '|', pass4 ? 'PASS' : 'FAIL')
  allPass = allPass && pass4

  console.log('\n结论：', allPass ? '✅ 前端推送链路（runPushTask）契约与字段消费均正确' : '❌ 存在失败用例')
  process.exitCode = allPass ? 0 : 1
}
main().catch((e) => { console.error('测试异常:', e); process.exitCode = 2 })
