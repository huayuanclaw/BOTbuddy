// scripts/test-channel-page-forum-dms.js
// Headless 逻辑点测：真实跑 pages/channel/channel.js 的新增方法（论坛帖子 + 频道私信 DMS），
// 覆盖真机才会暴露的行为：RichText JSON 扁平化、发帖校验、删帖二次确认、回帖只能用 reply、
// DMS 三段状态机（建会话 → 发送 → 撤回）。
// 用法：node scripts/test-channel-page-forum-dms.js
const path = require('path')
const Module = require('module')

// ── setData 路径 setter（支持 'threadForm.title' / 'list[0].x'）──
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
let modalConfirm = true
let loadingLog = []
global.wx = {
  showToast: (o) => toastLog.push((o && o.title) || 'toast'),
  showModal: (o) => { if (o && typeof o.success === 'function') o.success({ confirm: modalConfirm }) },
  showLoading: (o) => loadingLog.push(o && o.title),
  hideLoading: () => {},
  stopPullDownRefresh: () => {},
  getStorageSync: () => '',
  setStorageSync: () => {}
}
global.getApp = () => ({ globalData: {} })
global.getCurrentPages = () => []

// ── api（utils/request）mock：call / callAuto / callWithLoading 三个都返回 {ok,data,message} ──
let calls = []          // [{ action, payload }]
let apiImpl = () => Promise.resolve({ ok: true, data: {} })
const apiMock = {
  call: (action, payload) => { calls.push({ action, payload }); return apiImpl(action, payload) },
  callAuto: (action, payload) => { calls.push({ action, payload }); return apiImpl(action, payload) },
  callWithLoading: (action, payload) => { calls.push({ action, payload }); return apiImpl(action, payload) }
}
const requestMock = apiMock
const timeMock = { fmtCST: (t) => String(t || '') }
const dailyMock = { taskSourceDef: (k) => ({ key: k, label: k, icon: '📌' }) }

const origLoad = Module._load
Module._load = function (request) {
  if (request.endsWith('utils/request')) return requestMock
  if (request.endsWith('utils/time')) return timeMock
  if (request.endsWith('data/daily-modules')) return dailyMock
  return origLoad.apply(this, arguments)
}

let captured = null
global.Page = (cfg) => { captured = cfg }
require(path.resolve(__dirname, '../miniprogram/pages/channel/channel.js'))

function makeInstance() {
  const inst = Object.assign(Object.create(null), captured)
  inst.data = JSON.parse(JSON.stringify(captured.data))
  inst.setData = function (patch) {
    for (const k in patch) {
      if (k.indexOf('[') >= 0 || k.indexOf('.') >= 0) setPath(inst.data, k, patch[k])
      else inst.data[k] = patch[k]
    }
  }
  // 隔离：这些方法在真实页面里会触网/弹提示，测单个动作时先换成空实现
  inst.showResult = function (title, type, lines) {
    inst._result = { title, type, lines: lines || [] }
  }
  return inst
}

let pass = 0, fail = 0
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✅ ' + msg) }
  else { fail++; console.log('  ❌ ' + msg) }
}

// 官方帖子的 content 是 RichText JSON 字符串
const RICH = JSON.stringify({
  paragraphs: [
    { elems: [{ text: { text: '第一段正文' }, type: 1 }], props: {} },
    { elems: [{ text: { text: '第二段正文' }, type: 1 }], props: {} }
  ]
})

async function run() {
  // ===== 1. loadThreads：解析官方 {threads, is_finish} + RichText 扁平化 =====
  console.log('\n[1] loadThreads：列表解析 + RichText 扁平化')
  const a = makeInstance()
  a.data.channelId = 'cid-1'
  a.data.channelIsForum = true
  apiImpl = () => Promise.resolve({
    ok: true,
    data: {
      threads: [
        { guild_id: 'g', channel_id: 'cid-1', author_id: 'u1', thread_info: { thread_id: 'T1', title: '标题一', content: RICH, date_time: '2026-10-22T10:00:00+08:00' } },
        { author_id: 'u2', thread_info: { thread_id: 'T2', title: '标题二', content: '纯文本正文', date_time: '2026-10-22T11:00:00+08:00' } },
        { thread_info: { title: '没有 thread_id 的脏数据', content: '' } }
      ],
      is_finish: 1
    }
  })
  calls = []
  await a.loadThreads()
  ok(a.data.threadList.length === 2, '解析出 2 条（缺 thread_id 的脏数据被过滤）')
  // 列表片段走 _threadSnippet：空白折叠成单空格（列表里不该出现换行）
  ok(a.data.threadList[0].snippet === '第一段正文 第二段正文', 'RichText JSON 已扁平为纯文本（空白折叠），实际=' + JSON.stringify(a.data.threadList[0].snippet))
  ok(a.data.threadList[0].snippet.indexOf('paragraphs') < 0, '列表里不出现 JSON 原始字段名')
  ok(a.data.threadList[1].snippet === '纯文本正文', '普通文本原样保留（JSON.parse 不炸）')
  ok(a.data.threadList[0].threadId === 'T1' && a.data.threadList[0].authorId === 'u1', 'threadId/authorId 归位')
  ok(a.data.threadsLoaded === true && a.data.threadsLoading === false, '加载态复位')
  ok(calls.length === 1 && calls[0].action === 'channel/post_op' && calls[0].payload.op === 'thread_list', '走 channel/post_op op=thread_list')

  // ===== 2. loadThreads：未选子频道直接拦 =====
  console.log('\n[2] loadThreads：未选子频道拦截')
  const b = makeInstance()
  toastLog = []; calls = []
  await b.loadThreads()
  ok(calls.length === 0, '不发请求')
  ok(toastLog.some((t) => t.indexOf('子频道') >= 0), '提示先选子频道，实际=' + JSON.stringify(toastLog))

  // ===== 3. loadThreads：失败文案落到 threadHint，不抛异常 =====
  console.log('\n[3] loadThreads：失败降级')
  const c = makeInstance()
  c.data.channelId = 'cid-1'
  apiImpl = () => Promise.resolve({ ok: false, message: '该机器人未获得调用本接口的权限' })
  await c.loadThreads()
  ok(c.data.threadsLoading === false, '失败也复位加载态')
  ok(c.data.threadHint.indexOf('权限') >= 0, '失败原因进 threadHint，实际=' + c.data.threadHint)
  ok(c.data.threadList.length === 0, '失败不残留旧列表')

  // ===== 4. openThread：详情 + 优先用云端 _contentText =====
  console.log('\n[4] openThread：详情解析')
  const d = makeInstance()
  d.data.channelId = 'cid-1'
  apiImpl = () => Promise.resolve({
    ok: true,
    data: {
      thread: { author_id: 'u9', thread_info: { thread_id: 'T9', title: '详情标题', content: RICH, date_time: '2026-10-22T12:00:00+08:00' } },
      _contentText: '云端已扁平文本'
    }
  })
  calls = []
  await d.openThread({ currentTarget: { dataset: { id: 'T9' } } })
  ok(d.data.threadDetailOpen === true, '弹层打开')
  ok(d.data.threadDetail.threadId === 'T9' && d.data.threadDetail.authorId === 'u9', '详情字段归位')
  ok(d.data.threadDetail.contentText === '云端已扁平文本', '优先采用云端 _contentText')
  ok(calls[0].payload.op === 'get' && calls[0].payload.postId === 'T9', 'op=get 且 postId 正确')

  // 云端没给 _contentText 时本地扁平化兜底
  apiImpl = () => Promise.resolve({ ok: true, data: { thread: { author_id: 'u9', thread_info: { thread_id: 'T9', title: 'x', content: RICH } } } })
  const d2 = makeInstance()
  d2.data.channelId = 'cid-1'
  await d2.openThread({ currentTarget: { dataset: { id: 'T9' } } })
  // 详情保留段落换行（阅读区），与列表片段的单行折叠口径不同
  ok(d2.data.threadDetail.contentText === '第一段正文\n第二段正文', '本地扁平化兜底生效（段落保留换行），实际=' + JSON.stringify(d2.data.threadDetail.contentText))

  // ===== 5. submitThread：空正文 / 超长拦截 =====
  console.log('\n[5] submitThread：前置校验')
  const e = makeInstance()
  e.data.channelId = 'cid-1'
  toastLog = []; calls = []
  e.data.threadForm = { title: '', content: '   ', format: 1 }
  await e.submitThread()
  ok(calls.length === 0 && toastLog.some((t) => t.indexOf('正文') >= 0), '空正文不发请求')
  toastLog = []
  e.data.threadForm = { title: '', content: 'x'.repeat(2001), format: 1 }
  await e.submitThread()
  ok(calls.length === 0 && toastLog.some((t) => t.indexOf('2000') >= 0), '超 2000 字前端先拦')

  // ===== 6. submitThread：成功 → 清表单 + 重新拉列表 =====
  console.log('\n[6] submitThread：成功路径')
  const f = makeInstance()
  f.data.channelId = 'cid-1'
  f.data.threadForm = { title: '标题', content: '正文', format: 3 }
  calls = []
  apiImpl = (action, payload) => {
    if (payload && payload.op === 'create') return Promise.resolve({ ok: true, data: { result: { taskId: 'task-1', title: '标题' } } })
    return Promise.resolve({ ok: true, data: { threads: [] } })
  }
  await f.submitThread()
  const createCall = calls.filter((x) => x.payload.op === 'create')[0]
  ok(!!createCall, '调用了 op=create')
  ok(createCall.payload.format === 3, 'format 透传 Markdown=3')
  ok(f.data.threadForm.content === '' && f.data.threadForm.title === '', '成功后清空表单')
  ok(f._result && f._result.title.indexOf('已提交') >= 0, '结果面板提示已提交，实际=' + JSON.stringify(f._result && f._result.title))
  ok(calls.some((x) => x.payload.op === 'thread_list'), '发帖后自动刷新列表')

  // ===== 7. deleteThread：二次确认 =====
  console.log('\n[7] deleteThread：二次确认')
  const g = makeInstance()
  g.data.channelId = 'cid-1'
  calls = []
  modalConfirm = false
  await g.deleteThread({ currentTarget: { dataset: { id: 'T1' } } })
  ok(calls.length === 0, '点“取消”不发删除请求')
  modalConfirm = true
  apiImpl = () => Promise.resolve({ ok: true, data: {} })
  await g.deleteThread({ currentTarget: { dataset: { id: 'T1' } } })
  const delCall = calls.filter((x) => x.payload.op === 'delete_thread')[0]
  ok(!!delCall && delCall.payload.postId === 'T1', '确认后调 op=delete_thread 且 postId 正确')

  // ===== 8. submitThreadReply：只能走 reply，commentId 必填 =====
  console.log('\n[8] submitThreadReply：reply 唯一路径')
  const h = makeInstance()
  h.data.channelId = 'cid-1'
  h.data.threadDetail = { threadId: 'T1' }
  toastLog = []; calls = []
  h.data.threadReplyCommentId = ''
  h.data.threadReplyContent = '回复内容'
  await h.submitThreadReply()
  ok(calls.length === 0 && toastLog.some((t) => t.indexOf('评论 ID') >= 0), '缺 commentId 不发请求')
  h.data.threadReplyCommentId = 'C1'
  apiImpl = () => Promise.resolve({ ok: true, data: {} })
  await h.submitThreadReply()
  ok(calls[0].payload.op === 'reply', '调用 op=reply（绝不 op=comment）')
  ok(calls[0].payload.commentId === 'C1' && calls[0].payload.postId === 'T1', 'commentId/postId 正确')
  ok(h.data.threadReplyContent === '', '回复成功后清空输入')

  // ===== 8b. appendThread：改帖实现「追加补充」=====
  // 背景（2026-10-22 实测）：平台未向本应用开放「评论主帖」(POST .../comment)，
  //   且未开放「读评论列表」⇒ comment_id 拿不到 ⇒ 上一条 reply 路径实际走不通。
  //   故改用已授权的 PATCH /threads/{tid} 把内容追加到正文末尾。
  //   这里要钉死三件事：必须先确认、必须带对参数、失败不清空输入。
  console.log('\n[8b] appendThread：改帖追加（无评论接口后的替代路径）')
  const h2 = makeInstance()
  h2.data.channelId = 'cid-1'
  toastLog = []; calls = []
  // ① 没打开帖子 ⇒ 拦截
  h2.data.threadDetail = null
  h2.data.threadAppendContent = '补充一句'
  await h2.appendThread()
  ok(calls.length === 0 && toastLog.some((t) => t.indexOf('帖子') >= 0), '未打开帖子时不发请求')
  // ② 内容为空 ⇒ 拦截
  h2.data.threadDetail = { threadId: 'T1' }
  h2.data.threadAppendContent = '   '
  toastLog = []
  await h2.appendThread()
  ok(calls.length === 0 && toastLog.some((t) => t.indexOf('不能为空') >= 0), '空内容拦截')
  // ③ 超 500 字 ⇒ 拦截（与后端上限一致，前端先挡一道省一次请求）
  h2.data.threadAppendContent = new Array(502).join('字')
  toastLog = []
  await h2.appendThread()
  ok(calls.length === 0 && toastLog.some((t) => t.indexOf('500') >= 0), '超 500 字拦截')
  // ④ 取消确认 ⇒ 绝不发请求（这是改整篇正文，不可逆）
  h2.data.threadAppendContent = '补充一句'
  modalConfirm = false
  calls = []
  await h2.appendThread()
  ok(calls.length === 0, '点「取消」不发追加请求')
  // ⑤ 确认 ⇒ op=append，postId/content 正确
  modalConfirm = true
  apiImpl = () => Promise.resolve({ ok: true, data: { mode: 'richtext', appended: 4, originLength: 120 } })
  await h2.appendThread()
  const appendCall = calls.filter((x) => x.payload.op === 'append')[0]
  ok(!!appendCall, '确认后调 op=append')
  ok(appendCall.action === 'channel/post_op', '走 channel/post_op 路由')
  ok(appendCall.payload.postId === 'T1' && appendCall.payload.content === '补充一句', 'postId/content 正确')
  ok(appendCall.payload.commentId === undefined, '绝不夹带 commentId（这不是评论接口）')
  ok(h2.data.threadAppendContent === '', '成功后清空输入')
  ok(h2.data.threadAppendBusy === false, 'busy 状态已复位（否则按钮永久卡住）')
  ok(calls.some((x) => x.payload.op === 'get'), '追加成功后重新拉详情（弹层显示最新正文）')
  ok(!!(h2._result && String(h2._result.title).indexOf('追加') >= 0), '结果面板提示已追加，实际=' + JSON.stringify(h2._result && h2._result.title))
  // ⑥ 失败 ⇒ 保留输入（用户不必重打一遍）
  const h3 = makeInstance()
  h3.data.channelId = 'cid-1'
  h3.data.threadDetail = { threadId: 'T1' }
  h3.data.threadAppendContent = '别弄丢我'
  modalConfirm = true
  apiImpl = () => Promise.resolve({ ok: false, message: '原帖已达 2000 字上限' })
  await h3.appendThread()
  ok(h3.data.threadAppendContent === '别弄丢我', '失败时保留输入内容')
  ok(h3.data.threadAppendBusy === false, '失败也要复位 busy')

  // ===== 9. DMS 建会话 =====
  console.log('\n[9] createDms：建会话')
  const i = makeInstance()
  toastLog = []; calls = []
  i.data.selectedGuildId = 'guild-1'
  i.data.dmsForm = { recipientId: '', content: '' }
  await i.createDms()
  ok(calls.length === 0 && toastLog.some((t) => t.indexOf('接收者') >= 0), '缺 recipientId 拦截')
  i.data.dmsForm.recipientId = 'user-1'
  apiImpl = () => Promise.resolve({ ok: true, data: { dmsGuildId: 'dms-g-1', dmsChannelId: 'dms-c-1' } })
  await i.createDms()
  const createDmsCall = calls[0]
  ok(createDmsCall.action === 'channel/dms_op' && createDmsCall.payload.op === 'create', '走 channel/dms_op op=create')
  ok(createDmsCall.payload.sourceGuildId === 'guild-1', '带 sourceGuildId（真实频道 ID）')
  ok(i.data.dmsGuildId === 'dms-g-1', '私信 guild_id 落到 data.dmsGuildId（不是频道 ID）')

  // ===== 10. DMS 发送：必须用会话返回的 guild_id =====
  console.log('\n[10] sendDms：发送')
  const j = makeInstance()
  j.data.selectedGuildId = 'guild-1'
  toastLog = []; calls = []
  j.data.dmsForm = { recipientId: 'user-1', content: '你好' }
  j.data.dmsGuildId = ''
  await j.sendDms()
  ok(calls.length === 0 && toastLog.some((t) => t.indexOf('创建私信会话') >= 0), '未建会话时不发送')
  j.data.dmsGuildId = 'dms-g-1'
  apiImpl = () => Promise.resolve({ ok: true, data: { messageId: 'mid-1' } })
  await j.sendDms()
  ok(calls[0].payload.op === 'send' && calls[0].payload.dmsGuildId === 'dms-g-1', '发信用的是私信 guild_id')
  ok(calls[0].payload.content === '你好', '内容透传')
  ok(j.data.dmsMessageId === 'mid-1', '记录 message_id 供撤回')
  ok(j.data.dmsForm.content === '', '发送成功后清空输入')

  // ===== 11. DMS 撤回：无 message_id 拦截 + 确认后撤回 =====
  console.log('\n[11] recallDms：撤回')
  const k = makeInstance()
  k.data.selectedGuildId = 'guild-1'
  k.data.dmsGuildId = 'dms-g-1'
  toastLog = []; calls = []
  k.data.dmsMessageId = ''
  await k.recallDms()
  ok(calls.length === 0 && toastLog.some((t) => t.indexOf('message_id') >= 0), '无 message_id 不撤回')
  k.data.dmsMessageId = 'mid-9'
  modalConfirm = true
  apiImpl = () => Promise.resolve({ ok: true, data: {} })
  await k.recallDms()
  ok(calls[0].payload.op === 'recall' && calls[0].payload.messageId === 'mid-9', '撤回带正确 message_id')
  ok(k.data.dmsMessageId === '', '撤回成功后清空 message_id')

  // ===== 12. 隐私：失败时不得把原始 errMsg 当标题（只走 showResult 的 message）=====
  console.log('\n[12] 失败文案：不暴露堆栈')
  const l = makeInstance()
  l.data.channelId = 'cid-1'
  apiImpl = () => Promise.resolve({ ok: false, message: '频道操作失败(thread_list): 11253' })
  await l.loadThreads()
  ok(l.data.threadHint === '频道操作失败(thread_list): 11253', '原样透出云端 message（云端已做翻译）')
  ok(String(l.data.threadHint).indexOf('undefined') < 0, '无 undefined 拼接')

  console.log(`\n==== 结果：${pass} 通过 / ${fail} 失败 ====`)
  process.exit(fail === 0 ? 0 : 1)
}

run().catch((e) => { console.error('测试异常：', e); process.exit(2) })
