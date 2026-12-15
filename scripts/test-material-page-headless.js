// scripts/test-material-page-headless.js
// Headless 逻辑点测替身：mock Page/wx/req/API，真实跑 pages/admin/material/index 的页面方法，
// 覆盖真机点测要验的交互：列表加载+派生字段、ok 判定、上传（URL/云存储）、发送目标切换、删除、复制、缩略图回退。
// 用法：node scripts/test-material-page-headless.js
const path = require('path')
const Module = require('module')

// ── 路径 setter（支持 'list[0]._imgErr' / 'uploadForm.url'）──
function setPath(obj, p, val) {
  const segs = []
  const re = /([^.\[\]]+)|\[(\d+)\]/g
  let m
  while ((m = re.exec(p)) !== null) {
    if (m[1] !== undefined) segs.push(m[1])
    else if (m[2] !== undefined) segs.push(Number(m[2]))
  }
  let cur = obj
  for (let i = 0; i < segs.length - 1; i++) {
    const s = segs[i]
    if (cur[s] == null) cur[s] = (typeof segs[i + 1] === 'number') ? [] : {}
    cur = cur[s]
  }
  cur[segs[segs.length - 1]] = val
}

// ── 全局 mock ──
let toastLog = []
let clipLog = []
let modalConfirm = true // 默认点确认
global.wx = {
  showToast: (o) => toastLog.push((o && o.title) || 'toast'),
  showModal: (o) => { if (o && typeof o.success === 'function') o.success({ confirm: modalConfirm }) },
  setClipboardData: (o) => { clipLog.push((o && o.data) || ''); if (o && typeof o.success === 'function') o.success() },
  stopPullDownRefresh: () => {}
}

// ── API / req mock（可被每个用例重载）──
let apiImpl = {}
let reqImpl = {}
const apiMock = {
  material: new Proxy({}, { get: (_, k) => (apiImpl[k] || (() => Promise.resolve({}))) })
}
const requestMock = { call: (action, payload) => (reqImpl[action] || (() => Promise.resolve({}))) (payload) }

// 拦截页面里的 require('../../../../utils/api') 与 require('../../../../utils/request')
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request.endsWith('utils/api')) return apiMock
  if (request.endsWith('utils/request')) return requestMock
  return origLoad.apply(this, arguments)
}

let captured = null
global.Page = (cfg) => { captured = cfg }

// ── 加载页面（触发 Page(cfg) 捕获配置）──
require(path.resolve(__dirname, '../miniprogram/pages/admin/material/index/index.js'))

// ── 构造实例 ──
function makeInstance() {
  const inst = Object.assign(Object.create(null), captured)
  inst.data = JSON.parse(JSON.stringify(captured.data))
  inst._calls = []
  inst.setData = function (patch) {
    for (const k in patch) {
      if (k.indexOf('[') >= 0 || k.indexOf('.') >= 0) setPath(inst.data, k, patch[k])
      else inst.data[k] = patch[k]
    }
    inst._calls.push(patch)
  }
  return inst
}

// ── 断言工具 ──
let pass = 0, fail = 0
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✅ ' + msg) }
  else { fail++; console.log('  ❌ ' + msg) }
}

async function run() {
  // ===== 用例 1：列表加载 + 派生字段 + 目标列表 =====
  console.log('\n[1] loadAll：列表/派生字段/目标列表')
  apiImpl = {
    list: () => Promise.resolve({
      ok: true,
      data: {
        items: [
          { _id: 'm1', imageId: 'img1', url: 'https://x/p1.png', fileName: 'a.png', size: 2048, createdAt: 1700000000000, expiresAt: 1700000000 + 3600 },
          { _id: 'm2', imageId: 'img2', url: 'https://x/p2.png', fileName: 'b.png', size: 1500000, createdAt: 1700003600000, expiresAt: null }
        ],
        total: 2, apiTotal: 88, quota: 100
      }
    })
  }
  reqImpl = {
    'group/list': () => Promise.resolve({ ok: true, data: { list: [ { groupId: 'g1', name: '群A', memberCount: 5 }, { groupId: 'g2', name: '群B', member_count: 3 } ] } }),
    'channel/list': () => Promise.resolve({ ok: true, data: [ { channelId: 'c1', name: '频道甲' } ] })
  }
  const a = makeInstance()
  const padv = (n) => String(n).padStart(2, '0')
  await a.loadAll()
  ok(a.data.list.length === 2, 'list 渲染 2 条')
  ok(a.data.list[0]._sizeText === '2.0 KB', '_sizeText 字节→KB：' + a.data.list[0]._sizeText)
  ok(a.data.list[1]._sizeText === '1.43 MB', '_sizeText 字节→MB：' + a.data.list[1]._sizeText)
  const cd = new Date(1700000000000)
  ok(a.data.list[0]._createdText === `${cd.getFullYear()}-${padv(cd.getMonth()+1)}-${padv(cd.getDate())} ${padv(cd.getHours())}:${padv(cd.getMinutes())}`, '_createdText 本地时区格式化：' + a.data.list[0]._createdText)
  // expiresAt 秒→毫秒
  const expMs = (1700000000 + 3600) * 1000
  const expDate = new Date(expMs)
  ok(a.data.list[0]._expiresText === `${expDate.getFullYear()}-${padv(expDate.getMonth()+1)}-${padv(expDate.getDate())} ${padv(expDate.getHours())}:${padv(expDate.getMinutes())}`, '_expiresText 秒×1000 转毫秒：' + a.data.list[0]._expiresText)
  ok(a.data.list[1]._expiresText === '长期有效', 'expiresAt=null → 长期有效')
  ok(a.data.quota === 100 && a.data.total === 2 && a.data.apiTotal === 88, '统计字段 total/quota/apiTotal 透传')
  ok(a.data.groupPickerList.length === 2, 'groupPickerList 解析 2 项（含 member_count 兼容）')
  ok(a.data.groupPickerList[0].id === 'g1' && a.data.groupPickerList[0].name.indexOf('5人') >= 0, 'groupPicker 名称含人数')
  ok(a.data.channelPickerList.length === 1 && a.data.channelPickerList[0].id === 'c1', 'channelPickerList 解析 1 项')

  // ===== 用例 2：_call 业务失败是 resolve 非 reject =====
  console.log('\n[2] _call：业务失败（ok:false）显式判定')
  toastLog = []
  let threw = false
  try {
    const r = await a._call(() => Promise.resolve({ ok: false, message: '未登录' }), {}, 'ok')
    ok(r === null, '_call 在 ok:false 时返回 null（不死异常）')
    // 2026-10-22：新增 humanizeErr 友好化后，toast 不再原样回显 message，
    // 而是映射成可行动短句（401/未登录 → 「登录已过期，请重新进入后台」）。
    ok(toastLog.some((t) => t && t.indexOf('登录') >= 0), 'toast 走 humanizeErr：401 族映射为登录提示，实际=' + JSON.stringify(toastLog))
  } catch (e) { threw = true }
  ok(!threw, '业务失败走 resolve 分支，未抛到 try/catch 外')

  // 用例 2b：-502005 集合缺失必须映射成用户看得懂的短句（本项目线上踩过的坑：
  // 曾经把整段 errCode/errMsg/requestId 直接糊满屏，用户完全无法理解）
  toastLog = []
  await a._call(() => Promise.resolve({
    ok: false,
    message: 'DATABASE_COLLECTION_NOT_EXIST(-502005) errCode=-502005 errMsg=collection not exist requestId=abc stack=Error: ...'
  }), {}, 'ok')
  const lastToast = toastLog[toastLog.length - 1] || ''
  ok(lastToast === '素材库未初始化，请下拉刷新重试', '-502005 映射为「素材库未初始化」短句，实际=' + JSON.stringify(lastToast))
  ok(lastToast.indexOf('-502005') < 0 && lastToast.indexOf('requestId') < 0, '-502005 原始 errMsg/requestId 绝不外泄到 toast')

  // ===== 用例 3：上传 URL 模式 =====
  console.log('\n[3] confirmUpload：URL 模式校验 + 入库')
  apiImpl = { upload: (p) => { ok(p.url === 'https://x/p.png' && p.fileName === 'c.png', 'upload 入参含 url+fileName'); return Promise.resolve({ ok: true, data: { imageId: 'new', url: 'https://x/p.png' } }) } }
  const b = makeInstance()
  // 非法 URL：应直接 toast 并跳过调用
  let uploadCalled = false
  apiImpl.upload = (p) => { uploadCalled = true; return Promise.resolve({ ok: true, data: {} }) }
  b.data.uploadMode = 'url'; b.data.uploadForm = { url: 'not-a-url', fileName: '', note: '' }
  toastLog = []; await b.confirmUpload()
  ok(!uploadCalled && toastLog.some(t => t.indexOf('有效') >= 0), '非法 URL 被拦截，未发起 upload')
  // 合法 URL
  b.data.uploadForm = { url: 'https://x/p.png', fileName: 'c.png', note: '备注' }
  await b.confirmUpload()
  ok(uploadCalled, '合法 URL 发起 upload 入库')
  ok(b.data.showUpload === false, '上传成功后弹窗关闭')

  // ===== 用例 4：上传云存储模式 =====
  console.log('\n[4] confirmUpload：云存储 fileID 模式')
  let cloudArg = null
  apiImpl.upload = (p) => { cloudArg = p; return Promise.resolve({ ok: true, data: {} }) }
  const c = makeInstance()
  c.data.uploadMode = 'cloud'; c.data.uploadForm = { cloudFileId: 'cloud://b/p.png', fileName: '', note: '' }
  await c.confirmUpload()
  ok(cloudArg && cloudArg.cloudFileId === 'cloud://b/p.png' && !cloudArg.url, 'cloud 模式只传 cloudFileId')

  // ===== 用例 5：发送目标切换（group/c2c/channel）=====
  console.log('\n[5] 发送弹窗：目标类型切换重算 targetRange')
  const d = makeInstance()
  d.data.groupPickerList = [{ name: '群A(5人)', id: 'g1' }, { name: '群B(3人)', id: 'g2' }]
  d.data.channelPickerList = [{ name: '频道甲', id: 'c1' }]
  d.showSend({ currentTarget: { dataset: { item: { imageId: 'img1', url: 'https://x/p1.png', fileName: 'a.png' } } } })
  ok(d.data.showSend === true && d.data.sendForm.targetType === 'group', 'showSend 默认群')
  ok(JSON.stringify(d.data.targetRange) === JSON.stringify(['群A(5人)', '群B(3人)']), 'group 模式 targetRange=群名')
  d.onSendType({ currentTarget: { dataset: { type: 'c2c' } } })
  ok(d.data.sendForm.targetType === 'c2c' && d.data.targetRange.length === 0 && d.data.sendForm.targetOpenid === '', '切 c2c：targetRange 清空、openid 清空')
  d.onSendType({ currentTarget: { dataset: { type: 'channel' } } })
  ok(d.data.sendForm.targetType === 'channel' && JSON.stringify(d.data.targetRange) === JSON.stringify(['频道甲']), '切 channel：targetRange=频道名')

  // ===== 用例 6：onTargetPick 选中正确 id =====
  console.log('\n[6] onTargetPick：选中群→写入正确 openid')
  const e = makeInstance()
  e.data.sendForm.targetType = 'group'
  e.data.groupPickerList = [{ name: '群A', id: 'g1' }, { name: '群B', id: 'g2' }]
  e.data.targetRange = ['群A', '群B']
  e.onTargetPick({ detail: { value: 1 } })
  ok(e.data.targetIndex === 1 && e.data.sendForm.targetOpenid === 'g2', 'picker 选第 2 项 → openid=g2')

  // ===== 用例 7：confirmSend 校验 + 入参 =====
  console.log('\n[7] confirmSend：空目标拦截 + 宽高数字转换')
  toastLog = []
  const f = makeInstance()
  f.data.sendForm = { imageId: 'img1', url: 'https://x/p1.png', targetType: 'group', targetOpenid: '', content: 'hi', width: '', height: '' }
  await f.confirmSend()
  ok(toastLog.some(t => t.indexOf('选择发送目标') >= 0), '空 openid 被拦截提示')
  let sendArg = null
  apiImpl.send = (p) => { sendArg = p; return Promise.resolve({ ok: true, data: { messageId: 'm', mdContent: 'x' } }) }
  f.data.sendForm.targetOpenid = 'g1'; f.data.sendForm.width = '100'; f.data.sendForm.height = '200'
  await f.confirmSend()
  ok(sendArg && sendArg.targetOpenid === 'g1' && sendArg.width === 100 && sendArg.height === 200, 'width/height 转 Number 入参')
  ok(f.data.showSend === false, '发送成功后弹窗关闭')

  // ===== 用例 8：删除（modal 确认→调 delete→重载）=====
  console.log('\n[8] onDelete：确认后调 delete 并重载')
  let delArg = null, reloaded = false
  apiImpl.delete = (p) => { delArg = p; return Promise.resolve({ ok: true, data: { imageId: 'img1' } }) }
  const oldLoad = captured.loadAll
  captured.loadAll = async function () { reloaded = true }
  const g = makeInstance()
  g.onDelete({ currentTarget: { dataset: { item: { _id: 'm1', imageId: 'img1', fileName: 'a.png' } } } })
  await new Promise(r => setImmediate(r))
  ok(delArg && delArg.imageId === 'img1' && delArg._id === 'm1', 'delete 入参含 imageId+_id')
  ok(reloaded, '删除成功后触发 loadAll 重载')
  captured.loadAll = oldLoad

  // ===== 用例 9：复制 Markdown 引用 =====
  console.log('\n[9] onCopy：复制 ![](url)')
  let clip = null
  // 用例 12 还要用 clipLog 断言，这里覆盖后仍要同步写入 clipLog（否则后续用例拿到 undefined）
  global.wx.setClipboardData = (o) => { clip = o.data; clipLog.push((o && o.data) || ''); if (o.success) o.success() }
  const h = makeInstance()
  h.onCopy({ currentTarget: { dataset: { item: { fileName: 'a.png', url: 'https://x/p1.png' } } } })
  ok(clip === '![a.png](https://x/p1.png)', '复制内容 = ![fileName](url)')

  // ===== 用例 10：缩略图加载失败回退 =====
  console.log('\n[10] onThumbError：标记 _imgErr，WXML 走占位')
  const i = makeInstance()
  i.data.list = [{ _id: 'm1', url: 'https://x/p1.png' }]
  i.onThumbError({ currentTarget: { dataset: { idx: 0 } } })
  ok(i.data.list[0]._imgErr === true, '第 0 项 _imgErr=true → 回退占位')

  // ===== 用例 11：group/list 返回裸数组也能吃 =====
  console.log('\n[11] loadAll：group/list 裸数组兼容')
  apiImpl = { list: () => Promise.resolve({ ok: true, data: { items: [], total: 0, quota: 100 } }) }
  reqImpl = {
    'group/list': () => Promise.resolve({ ok: true, data: [ { groupId: 'g9', name: '裸数组群', memberCount: 2 } ] }),
    'channel/list': () => Promise.resolve({ ok: true, data: [] })
  }
  const j = makeInstance()
  await j.loadAll()
  ok(j.data.groupPickerList.length === 1 && j.data.groupPickerList[0].id === 'g9', '裸数组 group/list 仍解析成功')

  // ===== 用例 12：顶部磁贴「刷新列表」/「复制链接」（2026-10-22 重排后新增）=====
  console.log('\n[12] onRefresh / onCopyAll：顶部磁贴交互')
  apiImpl = { list: () => Promise.resolve({ ok: true, data: { items: [], total: 0, quota: 100 } }) }
  reqImpl = {
    'group/list': () => Promise.resolve({ ok: true, data: [] }),
    'channel/list': () => Promise.resolve({ ok: true, data: [] })
  }
  const k = makeInstance()
  toastLog = []
  await k.onRefresh()
  ok(k.data.loading === false, 'onRefresh 结束后 loading 复位（磁贴不卡在转圈态）')
  ok(toastLog.indexOf('已刷新') >= 0, '列表成功 → 提示「已刷新」，实际=' + JSON.stringify(toastLog))

  // 列表失败：绝不能再叠一条「已刷新」把云端原因盖掉
  apiImpl = { list: () => Promise.resolve({ ok: false, message: '无权限' }) }
  toastLog = []
  const k2 = makeInstance()
  await k2.onRefresh()
  ok(toastLog.indexOf('已刷新') < 0, '列表失败 → 不提示「已刷新」')
  ok(toastLog.some((t) => t.indexOf('权限') >= 0), '列表失败 → 只提示云端原因，实际=' + JSON.stringify(toastLog))

  // 空列表：不写剪贴板
  toastLog = []; clipLog = []
  const k3 = makeInstance()
  k3.data.list = []
  k3.onCopyAll()
  ok(clipLog.length === 0, '空列表 → 不调用剪贴板')
  ok(toastLog.some((t) => t.indexOf('暂无素材') >= 0), '空列表 → 提示「暂无素材可复制」')

  // 多条素材：逐行 Markdown 引用，空 url 必须被过滤
  toastLog = []; clipLog = []
  const k4 = makeInstance()
  k4.data.list = [
    { url: 'https://x/p1.png', fileName: 'a.png' },
    { url: 'https://x/p2.png', fileName: '' },
    { url: '' }
  ]
  k4.onCopyAll()
  ok(
    clipLog[0] === '![a.png](https://x/p1.png)\n![image](https://x/p2.png)',
    '复制内容 = 逐行 ![](url)、空 url 过滤、无文件名回退 image，实际=' + JSON.stringify(clipLog[0])
  )
  ok(toastLog.some((t) => t.indexOf('2 条') >= 0), '提示条数＝实际复制条数（2），实际=' + JSON.stringify(toastLog))

  console.log(`\n==== 结果：${pass} 通过 / ${fail} 失败 ====`)
  process.exit(fail === 0 ? 0 : 1)
}

run().catch(e => { console.error('测试异常：', e); process.exit(2) })
